// Bound the bytes we buffer even if the server omits Content-Length.
export async function readBounded(response: Response, size: number, packed = false) {
  const stream = packed ? response.body!.pipeThrough(new DecompressionStream('gzip')) : response.body!;
  const reader = stream.getReader();
  const out = new Uint8Array(size);
  let offset = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value.length > size - offset) {
      await reader.cancel();
      throw Error('Oversized cache entry');
    }
    out.set(value, offset);
    offset += value.length;
  }
  return out.subarray(0, offset);
}

export async function decodeSized(response: Response, size: number, packed: boolean) {
  const out = await readBounded(response, size, packed);
  if (out.length !== size) throw Error('Truncated cache entry');
  return out;
}

export async function sha256Hex(data: Uint8Array) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data as BufferSource));
  return Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
}

export async function matchesSha256(data: Uint8Array, expected: string) {
  return await sha256Hex(data) === expected;
}
