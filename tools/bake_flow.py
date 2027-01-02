"""Bake static Dark Soul flow fields from S6 player GLBs and the existing emissive masks.
Run with the path to public/game-assets/Player. Requires numpy, scipy and Pillow.
"""
import sys
from PIL import Image
from scipy import ndimage as nd
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import dijkstra
from pathlib import Path
import json,struct
import numpy as np
from scipy.spatial.transform import Rotation
HERE=Path(__file__).resolve().parent
ROOT=Path(sys.argv[1])
MAPS=HERE.parent/'client/src/common/munew-dark-soul'
SOURCES=HERE/'dark-soul-source'
class GLB:
    def __init__(self, path):
        b=path.read_bytes()
        assert b[:4]==b'glTF'
        n=struct.unpack_from('<I',b,12)[0]
        self.j=json.loads(b[20:20+n])
        self.bin=b[28+n:]
    def get(self,i):
        a=self.j['accessors'][i]
        v=self.j['bufferViews'][a['bufferView']]
        t=np.dtype({5126:'<f4',5121:'B',5120:'b',5123:'<u2',5125:'<u4'}[a['componentType']])
        c={'VEC3':3,'VEC4':4,'VEC2':2,'SCALAR':1}[a['type']]
        x=np.ndarray(shape=(a['count'],c),dtype=t,buffer=self.bin,offset=v.get('byteOffset',0)+a.get('byteOffset',0),strides=(v.get('byteStride',t.itemsize*c),t.itemsize))
        return np.maximum(-1,x.astype(float)/np.iinfo(t).max) if a.get('normalized',False) else x
rig=GLB(ROOT/'player.glb')
nodes=rig.j['nodes']
clip=rig.j['animations'][1]
assert clip['name']=='player_action_1'
for ch in clip['channels']:
    target=ch['target']
    nodes[target['node']][target['path']]=rig.get(clip['samplers'][ch['sampler']]['output'])[0]
basis=np.array([[1.,0,0,0],[0,0,1,0],[0,-1,0,0],[0,0,0,1]])
joints={0:basis}
def place(i,parent):
    node=nodes[i]
    t=np.eye(4)
    t[:3,:3]=Rotation.from_quat(node.get('rotation',[0,0,0,1])).as_matrix()
    t[:3,3]=node.get('translation',[0,0,0])
    world=parent@t
    if node['name'].startswith('bone_'):
        joints[int(node['name'].split('_')[1])+1]=world
    for child in node.get('children',[]):place(child,world)
place(1,basis)
A=np.array([joints[i] for i in range(len(joints))])
chest_local=np.array([.095,.17,0.])
chest=(A[19]@np.r_[chest_local, 1.])[:3]
parts=[]
labels={'head_15m':'helm','upper_15m':'armor','lower_15m':'pants','lower2_15m':'mantle','gloves_15m':'gloves','boots_15m':'boots','level_man022':'face'}
for stem in ['Helm','Armor','Pant','Glove','Boot']:
    glb=GLB(ROOT/(stem+'Male23.glb'))
    for mesh in glb.j['meshes']:
        p=mesh['primitives'][0]
        tx=glb.j['materials'][p['material']]['pbrMetallicRoughness']['baseColorTexture']['index']
        tex=glb.j['textures'][tx]
        ix=tex.get('extensions',{}).get('EXT_texture_webp',tex)['source']
        image=glb.j['images'][ix]
        key=image['name'].split('/')[-1]
        if key not in labels:
            assert key in ('hide','head_13m')
            continue
        name=labels[key]
        if name=='face':
            continue
        a=p['attributes']
        pos=glb.get(a['POSITION'])
        uv=glb.get(a['TEXCOORD_0'])
        ids=glb.get(a['JOINTS_0'])[:,0]
        assert np.allclose(glb.get(a['WEIGHTS_0'])[:,0],1)
        pos=(A[ids,:3,:3]@pos[:,:,None]).squeeze()+A[ids,:3,3]
        idx=(glb.get(p['indices']).ravel() if 'indices' in p else np.arange(len(pos))).reshape((-1,3))
        parts.append((name,pos,uv,idx,ids-1))
assert len(parts)==6

# Clearance is a design allowance in centimetres. These are open costume
# meshes, so their back faces do not provide a reliable thickness measurement.
def ramp(lo, hi, value):
    t = np.clip((value - lo) / (hi - lo), 0., 1.)
    return t * t * (3. - 2. * t)


def plate_depth(name, point, joint):
    """Limit the floor by the part, its distance to the backing and hinges."""
    up, front, across = point.T
    lateral = np.abs(across)
    if name == 'armor':
        # Spine1 sits 17 cm behind the sternum. The lining is 12 cm
        # forward at the centre, following the contour under the boss.
        # Keep the lower point deep until it reaches the articulated waist.
        boss = 1. - ramp(7.5, 15., np.hypot(lateral, 1.1 * up))
        pocket = boss * ramp(-5.5, -2.5, front) * ramp(-9., -6., up)
        backing = 5. + np.minimum(front, 0.) * (1. - .84 * pocket)
        breast = np.minimum(backing, 2.35 + 2.65 * boss)
        # Shell over the deltoid is thickest near its mounting. Taper the
        # pointed outer leaves and the lames below the shoulder pivot.
        mount = ramp(13., 21., lateral) * (1. - ramp(29., 46., lateral))
        shoulder = 1.25 + 2.95 * mount * ramp(-3., 10., up)
        arm = 1.25 + 1.05 * ramp(-12., 2., up)
        torso = np.where(front > -7., np.maximum(1.45, breast),
                         1.5 + 1.3 * ramp(-16., -3., up))
        torso = np.where(up < -9., 1.25 + .65 * ramp(-23., -12., up), torso)
        depth = np.where(np.isin(joint, [25, 34]), shoulder, torso)
        depth = np.where(np.isin(joint, [26, 27, 35, 36]), arm, depth)
    elif name == 'helm':
        # Thinner visor than crown; the sockets must stay clear of the face.
        depth = 1.15 + 1.05 * ramp(30., 44., up)
    elif name == 'gloves':
        depth = 1.15 + 1.25 * ramp(-47., -34., up) * (1. - ramp(-25., -9., up))
    elif name == 'boots':
        # Raised knee cup and shin spine, reduced at the ankle and toe.
        knee = 1. - ramp(6., 26., np.abs(up + 81.))
        depth = np.where(np.isin(joint, [4, 11]), 1.45 + 1.8 * knee, 1.25)
    elif name == 'pants':
        depth = 1.25 + 1.25 * ramp(-72., -52., up) * (1. - ramp(-41., -28., up))
    else:
        # Only the clasp is rigid. Leave the woven mantle uncut.
        depth = np.where(joint == 2, 1.35, 0.)
    return np.where(depth > 0., np.clip(depth, 1., 5.), 0.)


def structural_field(name, ink, cm, material, mirror, signed):
    # The smaller the local inscribed width, the thinner the remaining
    # web between openings. Carry the ridge's width out to its walls so a
    # wide pool keeps a bottom instead of turning into a shallow V groove.
    known = np.isfinite(material)
    fill = tuple(nd.distance_transform_edt(~known, return_indices=True)[1])
    stock = material[fill]
    radius = np.maximum(0., signed) * cm[fill]
    width = nd.maximum_filter(radius, 9)
    width = nd.gaussian_filter(width, 1.2)
    depth = 1. + (stock - 1.) * ramp(.20, 1.04, width)
    depth = np.minimum(stock, nd.gaussian_filter(depth, 1.15))
    depth = np.where(stock > 0., np.clip(depth, 1., 5.), 0.)
    # Profile R is signed clearance (in texels); G is actual floor depth
    # (0 = cloth, 51..255 = 1..5 cm); B marks a vertical mirrored seam.
    # Open beyond the authored ridge, even on a one-texel filament. Thick
    # plates carry a wider cold lip. Reserve the rest for the inner walls.
    lip = 1.06 + 1.50 * ramp(1.2, 4.9, depth)
    opening = signed + lip
    profile = np.stack([np.clip((opening+3.)/20., 0., 1.), depth/5., mirror], axis=-1)
    profile[opening < -2.9, :2] = 0.
    active = (ink > .235) & known & (stock > 0.)
    print(name, 'depth cm, min/p50/p95/max', np.percentile(depth[active], [0,50,95,100]).round(2))
    assert np.all((depth[active] >= 1.) & (depth[active] <= 5.))
    return profile


def raster(name,pos,uv,idx,ids,h,w):
    # Fold mirroring onto the closest occurrence; use a live bone correction
    # in the shader for overlapping charts and moving limbs.
    radius=np.full((h,w),np.inf)
    stock = np.full_like(radius, np.inf)
    cm = np.zeros_like(radius)
    mirror = np.zeros_like(radius)
    local = ((pos - chest) @ A[19, :3, :3]) * 100.
    # Find the shared sagittal edge on the front plate. The left and
    # right halves use the same UVs; a ray can cross this edge.
    mid = (np.abs(local[:,2]) < .1) & (local[:,1] > -5.) & (np.abs(local[:,0]) < 13.)
    seam = float(np.median(uv[mid,0])) if name == 'armor' and mid.any() else 0.
    # Fit one tangent plane to the raised front insert. Its faces have
    # different derivatives even though the recess is one continuous piece.
    fit = (np.abs(local[:,2]) < 14.) & (local[:,1] > -5.) & (np.abs(local[:,0]) < 13.)
    projection = None
    if seam:
        design = np.stack([np.abs(local[fit,2]), local[fit,0], np.ones(fit.sum())], axis=1)
        axis = np.linalg.lstsq(design, uv[fit]*[w,h], rcond=None)[0]
        projection = np.array([axis[0,0], -axis[1,1]])
        assert np.all((projection >= 2.) & (projection < 8.))
        print('chest chart px/cm', projection, 'mirror u', seam*w)
    for tri in idx:
        a,b,c=uv[tri]*[w,h]-.5
        mat=np.stack((b-a,c-a),axis=1)
        if abs(np.linalg.det(mat))<1e-8:
            continue
        x0,y0=np.maximum(np.floor(np.minimum.reduce([a,b,c])).astype(int),0)
        x1,y1=np.minimum(np.ceil(np.maximum.reduce([a,b,c])).astype(int)+1,[w,h])
        y,x=np.mgrid[y0:y1,x0:x1].reshape(2,-1)
        u,v=np.linalg.inv(mat)@(np.array([x,y])-a[:,None])
        inside=(u>=-1e-6)&(v>=-1e-6)&(u+v<=1.000001)
        world=np.stack([1-u-v,u,v],axis=1)@pos[tri]
        key=(y[inside],x[inside])
        radius[key]=np.minimum(radius[key],np.linalg.norm(world[inside]-chest,axis=1))
        if not inside.any():
            continue
        bary = np.stack([1-u-v,u,v],axis=1)[inside]
        pt = bary @ local[tri]
        joint = ids[tri][bary.argmax(axis=1)]
        # Use the more restrictive backing when a chart is reused.
        limit = plate_depth(name, pt, joint)
        basis = (local[tri][1:] - local[tri][0]).T @ np.linalg.inv(mat)
        size = np.sqrt(np.linalg.norm(np.cross(*basis.T)))
        cm[key] = np.where(limit < stock[key], np.clip(size, .08, .60), cm[key])
        stock[key] = np.minimum(stock[key], limit)
        if seam:
            front = (pt[:,1] > -6.) & (np.abs(pt[:,2]) < 13.) & (np.abs(pt[:,0]) < 11.)
            mirror[key] = np.maximum(mirror[key], front*seam)
    # Extend the projection tag through the texture filter's footprint.
    mirror = nd.maximum_filter(mirror, 5)
    return radius, cm, stock, mirror, projection

def bake(name,pos,uv,idx,ids):
    # Derive both outputs from immutable art. Never erode a previous bake.
    source = np.asarray(Image.open(SOURCES/(name+'-emit.webp')).convert('RGB'))
    ink = source.max(axis=2) / 255.
    h,w=ink.shape
    radius, cm, stock, mirror, projection = raster(name,pos,uv,idx,ids,h,w)
    visible=(ink>.045)&np.isfinite(radius)
    assert visible.any()
    # Cost on the 8-neighbour graph. Prefer the glowing core over dim edges.
    # A virtual source supplies every island and can restart across UV cuts.
    y,x=np.where(visible)
    n=len(y)
    ids=np.full((h,w),-1)
    ids[y,x]=np.arange(n)
    r=radius[visible]
    scale=np.clip(np.percentile(nd.maximum_filter(np.minimum(radius,2),3)[visible]-r,45),.001,.009)
    edges=[(np.full(n,n),np.arange(n),r*1.72)]
    for dy,dx in [(0,1),(1,0),(1,-1),(1,1)]:
        sel=(x+dx>=0)&(x+dx<w)&(y+dy<h)
        i=ids[y[sel],x[sel]]
        j=ids[y[sel]+dy,x[sel]+dx]
        ok=(j>=0)&(abs(r[i]-r[j])<.045)
        i,j=i[ok],j[ok]
        light=np.minimum(ink[visible][i],ink[visible][j])
        cost=np.maximum(.68*abs(r[i]-r[j]),.52*scale*np.hypot(dx,dy))*(1+.8*(1-light)**2)
        edges.extend([(i,j,cost),(j,i,cost)])
    rows,cols,weights=map(np.concatenate,zip(*edges))
    graph=coo_matrix((weights,(rows,cols)),shape=(n+1,n+1)).tocsr()
    arrival=dijkstra(graph,indices=n)[:n]
    # Blend graph distance with physical distance so disconnected embroidery
    # shares the wavefront. Pad outside the mask before filtering mip levels.
    arrival=np.clip(arrival-r*.72,0,r)
    travel=np.zeros_like(radius)
    travel[visible]=.62*r+.38*arrival
    dist,nearest=nd.distance_transform_edt(~visible,return_indices=True)
    travel=travel[tuple(nearest)]
    gy,gx=np.gradient(nd.gaussian_filter(travel,1.3))
    # Project onto the local ridge tangent using a structure tensor.
    iy,ix=np.gradient(nd.gaussian_filter(ink,1.1))
    xx,xy,yy=[nd.gaussian_filter(a,2.) for a in (ix*ix,ix*iy,iy*iy)]
    denom=xx+yy+1e-5
    vx=gx-.96*(xx*gx+xy*gy)/denom
    vy=gy-.96*(xy*gx+yy*gy)/denom
    length=np.maximum(1e-6,np.hypot(vx,vy))
    flow=np.stack([.5+.5*vx/length,.5+.5*vy/length,.06+travel*.57],axis=-1)
    flow=flow[tuple(nearest)]
    flow[dist>5]=0
    print(name,n,'texels',scale,'range',travel[visible].min(),travel[visible].max())
    assert np.isfinite(flow).all() and flow[:,:,2].max()<1
    def distance(mask):
        inside = mask > .235
        field = np.where(inside, nd.distance_transform_edt(inside) - .5,
                         .5 - nd.distance_transform_edt(~inside))
        return nd.gaussian_filter(field, .46) + .42 * (mask - .235)

    signed = distance(ink)
    if projection is not None:
        # The adjacent atlas island is not the other half of this cavity.
        # Reflect the visible half before computing its distance transform;
        # otherwise the packing margin becomes a spurious vertical wall.
        axis = int(round(mirror.max() * w))
        cols = np.arange(w)
        folded = np.where(cols < axis, 2 * axis - 1 - cols, cols)
        mirrored = distance(ink[:, np.clip(folded, 0, w-1)])
        signed = np.where(mirror > 0., mirrored, signed)
    profile = structural_field(name, ink, cm, stock, mirror, signed)
    # Keep the emission support strictly inside the opening. A narrow
    # branch retains a thread at its ridge, the boss has a broad dark shelf.
    depth = profile[...,1]*5.
    erosion = .06 + 3.55*ramp(1.30, 4.85, depth)
    core = ramp(erosion, erosion+.64, signed)
    core *= ramp(.17, .44, ink)
    emit = np.rint(source*core[...,None]).astype(np.uint8)
    clearance = np.rint(profile[...,0]*255)*20./255. - 3.
    lit = emit.max(axis=2) > 0
    assert np.all(clearance[lit] > 1.)
    assert 0 < lit.sum() < (clearance > 0).sum()
    print(name, 'core/opening', lit.sum(), (clearance > 0).sum())
    Image.fromarray(emit).save(MAPS/(name+'-emit.webp'),lossless=True,method=6)
    # Both panels are read together. On the breastplate, store the two
    # fitted texels/cm in their otherwise unused alpha channels.
    if projection is not None:
        flow = np.dstack([flow, np.full_like(ink, projection[0]/8.)])
        profile = np.dstack([profile, np.full_like(ink, projection[1]/8.)])
    data = np.rint(np.hstack([flow, profile]) * 255).astype(np.uint8)
    Image.fromarray(data).save(MAPS/(name+'-flow.webp'),lossless=True,method=6)


if __name__ == '__main__':
    for part in parts:
        bake(*part)
