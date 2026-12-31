"""After prepare.py, run python3 tools/check-shadow-filter.py on Linux with Mesa EGL/GLES.
Renders synthetic shadows into memory. WEBGPU defines exercise the GLSL branches
on GLES only. They do not test Babylon's shader translation or a WebGPU device.
"""
import ctypes as c
import math
import os
from pathlib import Path
import re

SIZE, PATCH, VIEW = 4096, 32, 256
ARRAY, TEX, FB = 0x8C1A, 0x0DE1, 0x8D40
I, U, F, P = c.c_int, c.c_uint, c.c_float, c.c_void_p
os.environ.update(EGL_PLATFORM='surfaceless', LIBGL_ALWAYS_SOFTWARE='true',
                  MESA_SHADER_CACHE_DISABLE='true')
egl, gl = c.CDLL('libEGL.so.1'), c.CDLL('libGLESv2.so.2')


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def setup():
    # Pointer-sized EGL handles must survive ctypes calls on 64-bit hosts.
    def call(name, result, types, *args):
        fn = getattr(egl, 'egl' + name)
        fn.restype, fn.argtypes = result, types
        value = fn(*args)
        require(value, f'EGL {name} failed ({egl.eglGetError():#x})')
        return value

    display = call('GetDisplay', P, [P], None)
    call('Initialize', I, [P, P, P], display, None, None)
    call('BindAPI', I, [U], 0x30A0)  # OpenGL ES
    config, count = P(), I()
    attrs = (I * 5)(0x3033, 1, 0x3040, 0x40, 0x3038)  # PBUFFER, ES3
    call('ChooseConfig', I, [P, P, P, I, P], display, attrs, c.byref(config), 1, c.byref(count))
    require(count.value, 'No EGL configuration supports OpenGL ES 3')
    ctx = call('CreateContext', P, [P, P, P, P], display, config, None, (I * 3)(0x3098, 3, 0x3038))
    call('MakeCurrent', I, [P] * 4, display, None, None, ctx)
    gl.glGetString.restype = c.c_char_p
    print(gl.glGetString(0x1F01).decode(), gl.glGetString(0x1F02).decode())

    def allocate(gen):
        obj = U()
        gen(1, c.byref(obj))
        return obj.value

    gl.glBindFramebuffer(FB, allocate(gl.glGenFramebuffers))
    color = allocate(gl.glGenTextures)
    gl.glBindTexture(TEX, color)
    gl.glTexStorage2D(TEX, 1, 0x8814, VIEW, VIEW)  # RGBA32F
    gl.glFramebufferTexture2D(FB, 0x8CE0, TEX, color, 0)
    require(gl.glCheckFramebufferStatus(FB) == 0x8CD5, 'RGBA32F framebuffer unavailable')
    gl.glViewport(0, 0, VIEW, VIEW)
    gl.glBindTexture(ARRAY, allocate(gl.glGenTextures))
    # Linear min/mag, compare to texture, LEQUAL. Use one depth24 cascade.
    for param, value in [(0x2801, 0x2601), (0x2800, 0x2601), (0x884C, 0x884E), (0x884D, 0x203)]:
        gl.glTexParameteri(ARRAY, param, value)
    gl.glTexStorage3D(ARRAY, 1, 0x81A6, SIZE, SIZE, 1)


VERTEX = """#version 300 es
void main() {
    gl_Position = vec4(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1., 0., 1.);
}
"""
FRAGMENT = """
layout(location=0) out vec4 frag;
void main() {
    // A 14-texel crop centred in the synthetic patch. Stay clear of cascade fade.
    vec2 p = (gl_FragCoord.xy / VIEW - .5) * 28. / SIZE;
#ifdef IS_NDC_HALF_ZRANGE
    float z = .5;
#else
    float z = 0.;
#endif
    float observed = csmShadow(vec3(p, z), 0.);
    float reference = 0.;
#ifdef CSM_PCF
#ifdef CSM_FINE_PCF
    const float w[5] = float[5](1., 3., 4., 3., 1.);
#else
    const float w[5] = float[5](0., 1., 2., 1., 0.);
#endif
    for (int j = 0; j < 5; j++) for (int i = 0; i < 5; i++) {
        vec2 uv = .5 * p + .5 + vec2(i-2, j-2) / SIZE;
        reference += w[i] * w[j] * texture(csmShadowMap, vec4(uv, 0., .5));
    }
    reference /= w[2] == 4. ? 144. : 16.;
#endif
    frag = vec4(observed, reference, 0., 1.);
}
"""


def program(fragment):
    def checked(obj, query, status, log):
        ok = I()
        query(obj, status, c.byref(ok))
        if not ok.value:
            buf = c.create_string_buffer(8192)
            log(obj, len(buf), None, buf)
            raise SystemExit(buf.value.decode())

    handle = gl.glCreateProgram()
    for stage, source in [(0x8B31, VERTEX), (0x8B30, fragment)]:
        shader = gl.glCreateShader(stage)
        gl.glShaderSource(shader, 1, c.byref(c.c_char_p(source.encode())), None)
        gl.glCompileShader(shader)
        checked(shader, gl.glGetShaderiv, 0x8B81, gl.glGetShaderInfoLog)
        gl.glAttachShader(handle, shader)
        gl.glDeleteShader(shader)
    gl.glLinkProgram(handle)
    checked(handle, gl.glGetProgramiv, 0x8B82, gl.glGetProgramInfoLog)
    gl.glUseProgram(handle)

    def loc(name):
        return gl.glGetUniformLocation(handle, name.encode())

    gl.glUniform1i(loc('csmShadowMap'), 0)
    gl.glUniform4f(loc('csmParams'), F(1), F(0), F(1), F(0))
    gl.glUniform2f(loc('csmMapSize'), F(SIZE), F(1 / SIZE))
    gl.glUniform1f(loc('csmFrustumZ[0]'), F(10))
    identity = (F * 16)(*(int(i % 5 == 0) for i in range(16)))
    gl.glUniformMatrix4fv(loc('csmLightMatrices[0]'), 1, 0, identity)
    gl.glDeleteProgram(handle)  # Released when the next program is bound.


def measure(label, field):
    grid = (U * PATCH**2)(*(0xC0000000 if field(x, y) else 0x40000000
                            for y in range(PATCH) for x in range(PATCH)))
    start = (SIZE - PATCH) // 2
    gl.glTexSubImage3D(ARRAY, 0, start, start, 0, PATCH, PATCH, 1, 0x1902, 0x1405, grid)
    gl.glDrawArrays(4, 0, 3)
    pixels = (F * (4 * VIEW**2))()
    gl.glReadPixels(0, 0, VIEW, VIEW, 0x1908, 0x1406, pixels)
    error = gl.glGetError()
    require(not error, f'GLES error {error:#x}')
    values = pixels[0::4]
    errors = [abs(a - b) for a, b in zip(values, pixels[1::4])]
    require(all(math.isfinite(e) and e < 0.00025 for e in errors), 'Unexpected PCF response')
    print(f'  {label}: max error {max(errors):.8g}, mean {sum(errors)/len(errors):.8g}')
    if label in ('dark', 'lit'):
        require(all(abs(x - int(label == 'lit')) < 1e-6 for x in values), 'Bad endpoint')
    else:
        require(sum(.001 < x < .999 for x in values) > 1000, 'No visible transition')
    if label == 'diagonal':
        dx = max(abs(x - values[i-1]) for i, x in enumerate(values) if i % VIEW)
        dy = max(abs(x - y) for x, y in zip(values, values[VIEW:]))
        print(f'    max adjacent delta {max(dx, dy):.8f}, 10-90% pixels {sum(.1 < x < .9 for x in values)}')


def main():
    path = Path(__file__).resolve().parents[1] / 'runtime/client/src/scenes/shadows.ts'
    require(path.exists(), 'Run python3 prepare.py first')
    source = path.read_text(encoding='utf-8')
    cascades = re.search(r'const CSM_MAX_CASCADES\s*=\s*(\d+)', source)
    code = re.search(r'function terrainCsmGlsl\(\): string \{\s*return `([^`]+)`', source)
    require(cascades and code and 'CSM_FINE_PCF' in code[1], 'Check prepared shadows.ts')
    header = f"""#version 300 es
precision highp float;
precision highp int;
#define CSM_MAX_CASCADES {cascades[1]}
#define texture2D texture
#define VIEW {VIEW}.0
#define SIZE {SIZE}.0
"""
    setup()
    for mode in ['', 'CSM_FLOAT', 'CSM_PCF', 'CSM_PCF CSM_FINE_PCF',
                 'CSM_PCF CSM_FINE_PCF WEBGPU IS_NDC_HALF_ZRANGE']:
        print('GLES', mode or 'no shadows')
        program(header + ''.join(f'#define {k}\n' for k in mode.split()) + code[1] + FRAGMENT)
        if 'CSM_PCF' in mode:
            measure('dark', lambda x, y: False)
            measure('lit', lambda x, y: True)
            measure('diagonal', lambda x, y: 3*x + 5*y >= 124)
            measure('noise', lambda x, y: (11*x + 17*y + 13*x*y) % 31 < 15)


if __name__ == '__main__':
    main()
