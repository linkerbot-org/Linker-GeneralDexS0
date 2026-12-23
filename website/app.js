'use strict'
const T = THREE, $ = id => document.getElementById(id)
const vec = (x=0,y=0,z=0) => new T.Vector3(x,y,z)
const pos = p => vec().fromArray(p)
const quat = p => new T.Quaternion(p[4],p[5],p[6],p[3]).normalize()
const icon = name => '<svg><use href="#'+name+'"/></svg>'
const rate = ([hits,n]) => (hits/n*100).toFixed(2)+'%'
let studio, visual, scene, camera, renderer, model, catalog, object, target, ghost, line, projection
let state, socket, pointer, home, yaw, pitch, scale
const links = [], trace = [], ray = new T.Raycaster()
const help = $('help').textContent
function send(op,v) {
  if (live && socket?.readyState===WebSocket.OPEN) socket.send(JSON.stringify({op,v}))
}
function material(color,metalness=.2,roughness=.46) {
  return new T.MeshStandardMaterial({color,metalness,roughness})
}
function unpack(b,Type) {
  return new Type(Uint8Array.from(atob(b),s=>s.charCodeAt(0)).buffer)
}
// Reflect a small studio lighting rig in the O30 metalwork only.
function handFinishes() {
  const canvas=document.createElement('canvas')
  canvas.width=512
  canvas.height=256
  const ctx=canvas.getContext('2d')
  ctx.fillStyle='#1e1f22'
  ctx.fillRect(0,0,512,256)
  ctx.fillStyle='#acadae'
  ctx.fillRect(0,0,512,85)
  ctx.fillStyle='#63656b'
  ctx.fillRect(0,165,512,91)
  ctx.fillStyle='white'
  for (const [x,y,w,h] of [[14,34,58,125],[110,42,16,116],[195,75,96,70],[328,28,32,156],[397,66,86,71]]) {
    ctx.fillRect(x,y,w,h)
  }
  const envMap=new T.CanvasTexture(canvas)
  studio=envMap
  envMap.mapping=T.EquirectangularReflectionMapping
  envMap.colorSpace=T.SRGBColorSpace
  function alloy(color,metalness,roughness,envMapIntensity) {
    return new T.MeshStandardMaterial({color,metalness,roughness,envMap,envMapIntensity})
  }
  const finishes={
    shell: alloy(0xe6e7e8,.78,.39,.91),
    pad: material(0xbac0c0,.05,.81),
    bearing: alloy(0xb4b5b6,.95,.29,.93),
    joint: alloy(0x333435,.7,.4,.7)
  }
  for (const finish of Object.values(finishes)) finish.vertexColors=true
  return finishes
}

// Each entry covers one contiguous part of the calibrated CAD mesh.
function handMesh(data,finishes) {
  const g=new T.BufferGeometry()
  g.setAttribute('position',new T.BufferAttribute(unpack(data.v,Float32Array),3))
  g.setIndex(new T.BufferAttribute(unpack(data.f,Uint32Array),1))
  g.computeVertexNormals()
  if (!data.parts) return new T.Mesh(g,finishes.shell)
  const light=unpack(data.light,Uint8Array)
  const color=new Uint8Array(light.length*3)
  light.forEach((v,i)=>color.fill(v,i*3,i*3+3))
  g.setAttribute('color',new T.BufferAttribute(color,3,true))
  let start=0
  const materials=data.parts.map(([faces,finish],i)=>{
    g.addGroup(start,3*faces,i)
    start+=3*faces
    return finishes[finish]
  })
  return new T.Mesh(g,materials)
}

function buildScene() {
  scene = new T.Scene()
  camera = new T.OrthographicCamera(-1,1,1,-1,.01,3)
  camera.up.set(0,0,1)
  renderer = new T.WebGLRenderer({antialias:true,alpha:true})
  renderer.setPixelRatio(Math.min(2,window.devicePixelRatio))
  $('stage').prepend(renderer.domElement)
  scene.add(new T.HemisphereLight(0xfffdfa,0xbfcedb,1.7))
  const key = new T.DirectionalLight(0xfff8ed,2.4)
  key.position.set(.25,-.36,1.1)
  key.target.position.set(-.07,0,.32)
  scene.add(key,key.target)
  const rim = new T.DirectionalLight(0xe3f3ff,1.5)
  rim.position.set(-2,3,1)
  scene.add(rim)
  {
    const texture=document.createElement('canvas')
    texture.width=texture.height=128
    const ctx=texture.getContext('2d'), gradient=ctx.createRadialGradient(64,64,0,64,64,64)
    gradient.addColorStop(0,'rgba(27,56,64,.23)')
    gradient.addColorStop(.55,'rgba(27,56,64,.08)')
    gradient.addColorStop(1,'rgba(27,56,64,0)')
    ctx.fillStyle=gradient
    ctx.fillRect(0,0,128,128)
    const shade=new T.Mesh(new T.PlaneGeometry(.31,.18),
      new T.MeshBasicMaterial({map:new T.CanvasTexture(texture),transparent:true,depthWrite:false}))
    shade.position.set(-.09,.016,.247)
    scene.add(shade)
  }
  const finishes=handFinishes(), handParts=new Map()
  for (const name of catalog.names) {
    const l = model.links.find(x=>x.link===name)
    if (!handParts.has(l.asset)) handParts.set(l.asset,handMesh(model.assets[l.asset],finishes))
    const group = new T.Group()
    const mesh = handParts.get(l.asset).clone()
    mesh.position.fromArray(l.p)
    mesh.rotation.set(...l.r,'ZYX')
    group.add(mesh)
    scene.add(group)
    links.push(group)
  }
  object=new T.Mesh(new T.BufferGeometry(),new T.MeshBasicMaterial({visible:false}))
  target=new T.Group()
  ghost=new T.Mesh(new T.BufferGeometry(),new T.MeshBasicMaterial({color:0x00b09a,transparent:true,opacity:.15,depthWrite:false}))
  target.add(ghost)
  line=new T.Line(new T.BufferGeometry(),new T.LineBasicMaterial({color:0xd64216,depthTest:false,transparent:true}))
  const tip=new T.Mesh(new T.SphereGeometry(.0021,16,10),
    new T.MeshBasicMaterial({color:0xff600e,depthTest:false,transparent:true}))
  tip.renderOrder=11
  line.add(tip)
  line.renderOrder=10
  line.visible=false
  scene.add(object,target,line)
  controls(renderer.domElement)
  new ResizeObserver(draw).observe($('stage'))
}

// Local coordinates keep the same face colours on the moving mesh and the target preview.
const paints = [0xffbe22,0xff5626,0x8452db,0x009886,0x326bea,0xec336b,0x58b33a].map(hex=>new T.Color(hex))
function paintMaterial(mode,extent) {
  const m=material(0xffffff,.04,.36)
  m.vertexColors=true
  m.onBeforeCompile=s=>{
    Object.assign(s.uniforms,{extent:{value:extent},paintMode:{value:mode},palette:{value:paints}})
    s.vertexShader='varying vec3 paint, faceDir;\nuniform vec3 extent;\n'+s.vertexShader.replace(
      '#include <begin_vertex>','#include <begin_vertex>\npaint=position/extent;faceDir=normal;')
    s.fragmentShader='varying vec3 paint, faceDir;\nuniform int paintMode;\nuniform vec3 palette[7];\n'
      +s.fragmentShader.replace('#include <color_fragment>',`
      #include <color_fragment>
      vec3 q = paintMode==3 ? normalize(paint) : paint;
      vec2 face = abs(faceDir.z)>.9 ? q.xy : (abs(faceDir.x)>.9 ? q.yz : q.xz);
      float ink=0.;
      if (paintMode==3 || (paintMode==2 && abs(faceDir.z)<.5)) {
        // Four smooth longitudinal panels, plus two distinct poles on a ball.
        vec2 uv=mat2(.707107,.707107,-.707107,.707107)*q.xy;
        vec2 a=max(fwidth(uv)*.6,vec2(.001));
        vec2 blend=smoothstep(-a,a,uv);
        vec3 upper=mix(palette[1],palette[0],blend.x);
        vec3 lower=mix(palette[2],palette[3],blend.x);
        diffuseColor.rgb=mix(lower,upper,blend.y);
        vec2 seam=1.-smoothstep(.011-a,.011+a,abs(uv));
        ink=.85*max(seam.x,seam.y);
        if (paintMode==3) {
          float d=abs(q.z)-.835;
          float w=max(.001,fwidth(d)*.65);
          vec3 cap=q.z>0.?palette[4]:palette[5];
          diffuseColor.rgb=mix(diffuseColor.rgb,cap,smoothstep(-w,w,d));
          ink=mix(ink,0.,smoothstep(-w,w,d))+1.-smoothstep(.011-w,.011+w,abs(d));
        }
      } else {
        // One off-axis mark on the end faces makes a turn visible even when looking down the axis.
        if(abs(faceDir.z)>.9){
          float d=length(face-vec2(-.48,.23));
          float w=max(.001,fwidth(d)*.65);
          ink=1.-smoothstep(.108-w,.108+w,d);
        }
        if(paintMode==0){
          float d=max(abs(face.x),abs(face.y));
          float w=max(.001,fwidth(d)*.65);
          ink=max(ink,.48*smoothstep(.985-w,.985+w,d));
        }
      }
      diffuseColor.rgb=mix(diffuseColor.rgb,vec3(1.,.975,.91),clamp(ink,0.,1.));
    `)
  }
  return m
}
function primitive(family) {
  // Keep the picking mesh and target outline independent from the painted surfaces.
  const g=object.geometry.clone()
  const extent=g.boundingBox.getSize(vec()).multiplyScalar(.5)
  const mode=({pentagon:1,cylinder:2,sphere:3})[family]||0
  const {position,normal}=g.attributes
  const colors=new T.BufferAttribute(new Float32Array(position.count*3),3)
  const n=vec()
  for(let i=0;i<normal.count;i++){
    n.fromBufferAttribute(normal,i)
    let side=n.z>0?4:5
    if(mode===3 || (mode===2 && Math.abs(n.z)<.5)){
      n.fromBufferAttribute(position,i)
      if(mode===2)n.z=0
      n.normalize()
      normal.setXYZ(i,n.x,n.y,n.z)
    }else if(Math.abs(n.z)<.5){
      const angle=Math.atan2(n.y,n.x)/(2*Math.PI)
      side=mode===1?[0,1,6,3,2][(Math.floor((angle+.15)*5)+5)%5]:(Math.round(angle*4)+4)%4
    }
    const c=paints[side]
    colors.setXYZ(i,c.r,c.g,c.b)
  }
  g.setAttribute('color',colors)
  return new T.Mesh(g,paintMaterial(mode,extent))
}

// Physical picking and goal tolerances stay in the policy's original reference frame.
// The models below are rigid visual shells only. Their local modelling unit is 1 mm.
const everyday = (() => {
  const PI=Math.PI, TAU=2*PI
  const textureCache=new Map()
  function rng(seed=17){
    return ()=>((seed=Math.imul(1664525,seed)+1013904223>>>0)/4294967296)
  }
  function texture(name,w,h,paint,linear=false){
    if(textureCache.has(name))return textureCache.get(name)
    const c=document.createElement('canvas')
    c.width=w;c.height=h
    const ctx=c.getContext('2d')
    paint(ctx,w,h)
    const map=new T.CanvasTexture(c)
    if(!linear)map.colorSpace=T.SRGBColorSpace
    map.anisotropy=Math.min(8,renderer.capabilities.getMaxAnisotropy())
    textureCache.set(name,map)
    return map
  }
  function face(c,color,d){
    c.fillStyle=color
    c.fill(new Path2D(d))
  }
  function oval(c,color,x,y,rx,ry=rx,rotation=0){
    c.fillStyle=color
    c.beginPath()
    c.ellipse(x,y,rx,ry,rotation,0,TAU)
    c.fill()
  }
  function text(c,str,x,y,font,color){
    c.fillStyle=color
    c.font=font
    c.textAlign='center'
    c.textBaseline='middle'
    c.fillText(str,x,y)
  }
  function part(parent,geometry,mat,x=0,y=0,z=0){
    const m=new T.Mesh(geometry,mat)
    m.position.set(x,y,z)
    parent.add(m)
    return m
  }
  // Assign an odd number of segments. The centre spans a flat face, the
  // remaining vertices smoothly round each edge without inflating the bounds.
  function rounded(w,h,d,r){
    const n=7, g=new T.BoxGeometry(1,1,1,n,n,n)
    const p=g.attributes.position,normal=g.attributes.normal
    const inner=vec(w/2-r,h/2-r,d/2-r),v=vec(),s=vec()
    for(let i=0;i<p.count;i++){
      v.fromBufferAttribute(p,i)
      s.set(Math.sign(v.x),Math.sign(v.y),Math.sign(v.z))
      v.multiplyScalar(2*n).sub(s).normalize()
      normal.setXYZ(i,v.x,v.y,v.z)
      v.multiplyScalar(r).add(s.multiply(inner))
      p.setXYZ(i,v.x,v.y,v.z)
    }
    return g
  }
  function plane(parent,map,w,h,at,right,up){
    const m=part(parent,new T.PlaneGeometry(w,h),
      new T.MeshStandardMaterial({map,roughness:.66}),...at)
    const u=vec(...right),v=vec(...up)
    m.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(u,v,vec().crossVectors(u,v)))
    return m
  }
  function turned(parent,geometry,mat,x,y,z){
    const m=part(parent,geometry,mat,x,y,z)
    m.rotation.x=PI/2
    return m
  }
  function tile(w,h,r,depth){
    const s=new T.Shape()
    s.moveTo(-w/2+r,-h/2)
    s.lineTo(w/2-r,-h/2);s.quadraticCurveTo(w/2,-h/2,w/2,-h/2+r)
    s.lineTo(w/2,h/2-r);s.quadraticCurveTo(w/2,h/2,w/2-r,h/2)
    s.lineTo(-w/2+r,h/2);s.quadraticCurveTo(-w/2,h/2,-w/2,h/2-r)
    s.lineTo(-w/2,-h/2+r);s.quadraticCurveTo(-w/2,-h/2,-w/2+r,-h/2)
    return new T.ExtrudeGeometry(s,{depth,bevelEnabled:true,bevelThickness:.08,bevelSize:.11,bevelSegments:2,curveSegments:6})
  }
  function cube(root,[w]){
    const step=w/3
    const core=rounded(step-.56,step-.56,step-.56,step*.12)
    const patch=tile(step*.885,step*.885,step*.092,.2)
    const black=material(0x14161b,.07,.4)
    const colors=[0xffcf05,0xfafaf2,0xe51224,0xff6307,0x055ed7,0x00965a].map(v=>material(v,.015,.32))
    for(let x=-1;x<=1;x++)for(let y=-1;y<=1;y++)for(let z=-1;z<=1;z++){
      if(!(x||y||z))continue
      const cell=part(root,core,black,x*step,y*step,z*step)
      for(const [i,s] of [x,y,z].entries()){
        if(s===0)continue
        const tag=part(cell,patch,colors[2*i+(s<0?1:0)])
        tag.position.setComponent(i,s*(step/2-.28))
        if(i===0)tag.rotation.y=s*PI/2
        else if(i===1)tag.rotation.x=-s*PI/2
        else if(s<0)tag.rotation.y=PI
      }
    }
  }
  function seam(x,y,z){
    const a=2.9*(x*x-y*y)
    return (z-a)/Math.sqrt(Math.max(.12,1+33.64*(x*x+y*y)-(z-2*a)**2))
  }
  function felt(c,w,h){
    const pixels=c.createImageData(w,h),d=pixels.data,rand=rng(304)
    for(let j=0;j<h;j++){
      const lat=(j+.5)*PI/h,y=Math.cos(lat),r=Math.sin(lat)
      for(let i=0;i<w;i++){
        const lon=(i+.5)*TAU/w
        const x=-r*Math.cos(lon),z=r*Math.sin(lon)
        const dist=Math.abs(seam(x,y,z))+(rand()-.5)*.009
        const n=(rand()+rand()-1)*58
        const rgb=dist<.043?[244,243,215]:dist<.057?[119,143,15]:[193,220,12]
        const k=4*(j*w+i)
        d[k]=rgb[0]+n;d[k+1]=rgb[1]+n;d[k+2]=rgb[2]+n*.56;d[k+3]=255
      }
    }
    c.putImageData(pixels,0,0)
    for(const x of [.25,.75]){
      c.save();c.translate(w*x,h/2)
      c.rotate(-.11);c.transform(1,0,-.18,1,0,0)
      text(c,'ACE',0,-10,'900 58px Arial, sans-serif','#263721')
      face(c,'#263721','M-66 11 Q-5 18 68 -1 Q28 21 -66 16Z')
      text(c,'3',0,43,'bold 32px Arial, sans-serif','#253623')
      c.restore()
    }
    c.lineWidth=1.15
    for(let i=0;i<100000;i++){
      c.strokeStyle=rand()<.5?'rgba(255,255,197,.28)':'rgba(94,114,0,.19)'
      const x=rand()*w,y=rand()*h,a=TAU*rand()
      c.beginPath();c.moveTo(x,y);c.lineTo(x+5*Math.sin(a),y+4*Math.cos(a));c.stroke()
    }
  }
  function tennis(root,[d]){
    const r=d*.5, g=new T.SphereGeometry(r,160,96)
    const p=g.attributes.position
    for(let i=0;i<p.count;i++){
      const v=vec().fromBufferAttribute(p,i).normalize()
      const dist=seam(v.x,v.y,v.z)
      v.multiplyScalar(r*(1-.012*Math.exp(-(dist*dist)/.0022)))
      p.setXYZ(i,v.x,v.y,v.z)
    }
    g.computeVertexNormals()
    const feltMap=texture('felt',2048,1024,felt)
    const fuzz=texture('fiber',512,512,(c,w,h)=>{
      const b=c.createImageData(w,h),rand=rng(911)
      for(let i=0;i<b.data.length;i+=4){
        b.data[i]=b.data[i+1]=b.data[i+2]=255*rand();b.data[i+3]=255
      }
      c.putImageData(b,0,0)
    },true)
    const ball=part(root,g,new T.MeshStandardMaterial({roughness:1,map:feltMap,bumpMap:fuzz,bumpScale:.00017}))
    // The printed stamp turns with the actual ball, including axial roll.
    const front=vec(.71,-.42,.56).normalize(), right=vec().crossVectors(vec(-.32,-.88,-.34),front).normalize()
    ball.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(right,vec().crossVectors(front,right),front))
    ball.rotateZ(.32);ball.rotateY(-.24)
    const rand=rng(8821),vtx=[]
    for(let i=0;i<24000;i++){
      const a=rand()*TAU,b=rand()*2-1,k=Math.sqrt(1-b*b),x=k*Math.sin(a),z=k*Math.cos(a)
      if(Math.abs(seam(x,b,z))<.044)continue
      const l=r+.13+.24*rand()
      vtx.push(r*x,r*b,r*z,l*x+.24*(rand()-.5),l*b+.24*(rand()-.5),l*z+.24*(rand()-.5))
    }
    const hairs=new T.BufferGeometry()
    hairs.setAttribute('position',new T.Float32BufferAttribute(vtx,3))
    ball.add(new T.LineSegments(hairs,new T.LineBasicMaterial({color:0xdaec49,opacity:.21,transparent:true,depthWrite:false})))
  }
  function barcode(c,x,y,w,h){
    const random=rng(189)
    c.fillStyle='#fffbe9';c.fillRect(x,y,w,h)
    c.fillStyle='#18252b'
    for(let i=9;i<w-12;){
      const bar=1+Math.floor(random()*4)
      c.fillRect(x+i,y+8,bar,h-36)
      i+=bar+1+random()*4
    }
    text(c,'8  036280  304101',x+w/2,y+h-14,'bold 17px monospace','#232832')
  }
  function citrus(c,x,y,r){
    c.save();c.translate(x,y);c.scale(r,r)
    oval(c,'#f48708',.04,.06,1.04)
    oval(c,'#fffbdc',0,0,1)
    oval(c,'#ffb91e',0,0,.86)
    for(let i=0;i<9;i++){
      c.rotate(TAU/9)
      face(c,'#fff6cc','M0 0 L-.025 -.88 L.025 -.88 Z')
      face(c,'#ff8016','M.04 -.76 Q.22 -.81 .45 -.64 L.064 -.16 Z')
      oval(c,'#ffd868',.18,-.63,.024,.082,.31)
    }
    oval(c,'#fff4ba',0,0,.1)
    c.restore()
  }
  function sodaLabel(c,w,h){
    const bg=c.createLinearGradient(0,0,0,h)
    bg.addColorStop(0,'#ffac12');bg.addColorStop(.32,'#ff6714')
    bg.addColorStop(.67,'#f6370a');bg.addColorStop(1,'#e92d0b')
    c.fillStyle=bg;c.fillRect(0,0,w,h)
    const rand=rng(55)
    for(let i=0;i<245;i++){
      const x=rand()*w,y=rand()*h,r=2+rand()**3*22
      c.beginPath();c.arc(x,y,r,0,TAU);c.strokeStyle='#ffed9360';c.lineWidth=3;c.stroke()
      oval(c,'#fff7b864',x-.42*r,y-.55*r,.18*r)
    }
    for(const mid of [512,1536]){
      c.save();c.translate(mid,0)
      face(c,'#ff9f0b','M-512 856 Q-220 990 20 785 T512 856 V1024 H-512Z')
      face(c,'#ffcf31','M-512 950 Q-220 1060 20 900 T512 950 V1024 H-512Z')
      face(c,'#146245','M-35 690 Q-220 690 -235 530 Q-92 481 -35 690')
      face(c,'#258946','M42 640 Q55 491 254 562 Q217 716 42 640')
      citrus(c,0,732,161)
      c.rotate(-.098);c.translate(-38,0);c.transform(1,0,-.105,1,39,0)
      text(c,'S U N   S O D A',0,160,'900 48px Arial, sans-serif','#fff5d2')
      for(const [dy,ink] of [[18,'#961d0d'],[0,'#fffbe6']])
        text(c,'Pop',0,370+dy,'italic 900 278px Georgia, serif',ink)
      c.restore()
      text(c,'O R A N G E',mid,953,'900 41px Arial, sans-serif','#70270b')
    }
    for(let side of [0,1024]){
      c.save();c.translate(side,0)
      c.fillStyle='#fff2cc'
      for(let i=0;i<13;i++)c.fillRect(-102,240+i*22,140+rand()*70,5)
      text(c,'SPARKLING',0,190,'bold 32px sans-serif','#fffde7')
      if(side)barcode(c,-125,647,250,164)
      c.restore()
    }
  }
  function soda(root,[d,h]){
    const r=d/2,t=h/2, shoulder=Math.min(r*.235,h*.12)
    const metal=new T.MeshStandardMaterial({color:0xd0d4d6,roughness:.31,metalness:.84,envMap:studio,envMapIntensity:1.24})
    const dark=new T.MeshStandardMaterial({color:0x6c747b,roughness:.42,metalness:.62,envMap:studio})
    const blush=material(0xf76b12,.27,.38)
    function revolve(points,mat){
      const geometry=new T.LatheGeometry(points.map(x=>new T.Vector2(...x)),96)
      return turned(root,geometry,mat,0,0,0)
    }
    const a=t-shoulder,b=-t+shoulder*.66,shoulderEnd=t-1.2
    const wrap=texture('soda',2048,1024,sodaLabel)
    const label=new T.MeshStandardMaterial({map:wrap,roughness:.30,metalness:.18,envMap:studio,envMapIntensity:.55})
    turned(root,new T.CylinderGeometry(r,r,a-b,96,1,true),label,0,0,(a+b)/2)
    revolve([[r,a],[r-.08,a+.55],[r-.32,a+1.1],[r*.865,shoulderEnd-.8],[r*.86,shoulderEnd],[r*.86,t-.5]],blush)
    revolve([[0,-t+2.4],[r*.68,-t+1.4],[r*.78,-t+.25],[r*.8,-t+.08],[r*.86,-t+.15],
      [r*.92,-t+1.2],[r,b]],metal)
    revolve([[r*.895,t-.98],[r*.895,t-.25],[r*.815,t-.25],[r*.79,t-1.45],[r*.74,t-1.72],
      [r*.696,t-1.08],[0,t-1.08]],metal)
    for(const [z,radius,tube] of [[t-.46,r*.855,.52],[t-1.29,r*.736,.19],[-t+.44,r*.814,.43]]){
      part(root,new T.TorusGeometry(radius,tube,10,80),metal,0,0,z)
    }
    // The score, pressed opening and pull ring sit within the rolled lip.
    const lid=new T.Group()
    root.add(lid);lid.position.z=t-1.02
    lid.rotation.z=-1.05
    const dent=part(lid,new T.CircleGeometry(r*.31,50),dark,0,r*.345,0)
    dent.scale.y=.82
    const inset=part(lid,new T.CircleGeometry(r*.285,50),metal,0,r*.345,.025)
    inset.scale.y=.81
    const tab=new T.Shape()
    tab.absellipse(0,-r*.12,r*.19,r*.345,0,TAU,false,0)
    const hole=new T.Path()
    hole.absellipse(0,-r*.258,r*.132,r*.135,0,TAU,true,0)
    tab.holes.push(hole)
    const tabGeo=new T.ExtrudeGeometry(tab,{depth:.28,bevelSize:.21,bevelThickness:.13,bevelSegments:3,curveSegments:24})
    part(lid,tabGeo,dark,0,.25,.14)
    part(lid,tabGeo,metal,0,0,.34)
    turned(lid,new T.CylinderGeometry(r*.063,r*.074,.31,32),dark,0,0,.74)
    part(root,new T.TorusGeometry(r*.57,.28,8,64),dark,0,0,-t+1.43)
  }
  function cow(c,x,y,r){
    c.save();c.translate(x,y);c.scale(r/100,r/100)
    const ink='#142947',milk='#fff9ed'
    for(let s of [-1,1]){
      oval(c,ink,s*82,-36,32,21,s*-.33)
      oval(c,'#ec927c',s*88,-35,16,9)
      oval(c,'#f4be5f',s*48,-69,10,25,s*-.39)
    }
    oval(c,ink,0,4,83,86)
    oval(c,milk,0,4,78,81)
    face(c,ink,'M-72 -22 Q-60 -73 -20 -72 Q11 -57 -17 -28 Q-4 21 -67 10Z')
    oval(c,ink,55,-30,16,24,-.6)
    oval(c,ink,36,0,7,10)
    oval(c,milk,-37,-6,9,11)
    oval(c,ink,-36,-5,5,7)
    oval(c,ink,0,54,70,43)
    oval(c,'#ffad9a',0,53,65,38)
    for(let sx of [-27,27])oval(c,ink,sx,50,5,8)
    c.restore()
  }
  function cartonLabel(c,w,h,variant){
    const blue='#0b4cb2',cream='#fff9eb',deep='#152c64'
    c.fillStyle=cream;c.fillRect(0,0,w,h)
    face(c,blue,'M0 0 H960 V92 Q714 45 496 104 T0 88Z')
    face(c,'#83cdeb','M0 505 Q168 400 467 484 T960 480 V600 H0Z')
    face(c,blue,'M0 528 Q110 576 426 513 T960 518 V600 H0Z')
    if(variant===0){
      oval(c,'#badeee',206,305,168)
      cow(c,206,294,146)
      text(c,'MEADOW   DAIRY',637,190,'bold 41px Arial, sans-serif',blue)
      text(c,'MILK',633,322,'900 174px Arial, sans-serif',deep)
      text(c,'W H O L E   M I L K',631,437,'bold 34px Arial, sans-serif',blue)
      text(c,'3.5%    ·    FARM FRESH',488,553,'bold 24px Arial, sans-serif',cream)
    }else if(variant===1){
      c.fillStyle='#cae9f5';c.fillRect(0,0,w,h)
      for(let i=0;i<5;i++)oval(c,'#fffcee',180+i*55,210-i%2*22,52,40)
      oval(c,'#fcb22d',788,166,85)
      face(c,'#57b678','M0 321 Q201 222 570 341 T960 298 V600 H0Z')
      face(c,'#0a8569','M0 459 Q460 273 960 390 V600 H0Z')
      face(c,blue,'M0 511 Q516 399 960 494 V600 H0Z')
      cow(c,694,316,162)
      text(c,'DAIRY',276,374,'900 108px Arial, sans-serif',cream)
      text(c,'F R E S H    M I L K',458,536,'bold 32px Arial, sans-serif',cream)
    }else{
      text(c,'WHOLE MILK',480,208,'900 76px Arial, sans-serif',deep)
      c.fillStyle=blue
      for(let i=0;i<6;i++)c.fillRect(76,284+i*27,380-i%3*38,9)
      barcode(c,576,270,302,162)
    }
  }
  function folded(c,w,h,end){
    c.fillStyle=end?'#1056bf':'#fff6e5';c.fillRect(0,0,w,h)
    face(c,end?'#2d77d4':'#e8edf1','M0 0 L290 307 L0 600Z')
    face(c,end?'#1450a4':'#d4dce5','M600 0 L310 307 L600 600Z')
    c.fillStyle=end?'#0e439b':'#c1cfdb';c.fillRect(0,284,600,53)
    c.fillStyle=end?'#5397e4':'#fffdf1';c.fillRect(0,296,600,25)
    text(c,'DAIRY   03    B',326,428,'bold 29px monospace',end?'#dcedff':'#476187')
    if(!end){
      oval(c,'#224783',151,135,82);oval(c,'#a1b4c3',151,135,75);oval(c,'#d5e0e1',151,135,60)
      for(let i=0;i<23;i++){
        oval(c,'#edf3f7',151+66*Math.cos(TAU*i/23),135+66*Math.sin(TAU*i/23),4)
      }
    }
  }
  function milk(root,[w,d,h]){
    const edge=.86
    part(root,rounded(w,d,h,edge),material(0xedf3ee,0,.67))
    const a=w/2+.018,b=d/2+.018,m=h/2+.018
    const label=i=>texture('carton'+i,960,600,(c,x,y)=>cartonLabel(c,x,y,i))
    plane(root,label(0),h-1.1,d-1.1,[a,0,0],[0,0,1],[0,-1,0])
    plane(root,label(1),h-1.1,w-1.1,[0,b,0],[0,0,1],[1,0,0])
    plane(root,label(0),h-1.1,d-1.1,[-a,0,0],[0,0,-1],[0,-1,0])
    plane(root,label(2),h-1.1,w-1.1,[0,-b,0],[0,0,1],[-1,0,0])
    for(const s of [-1,1]){
      const map=texture('fold'+s,600,600,(c,x,y)=>folded(c,x,y,s===-1))
      plane(root,map,w-1.1,d-1.1,[0,0,s*m],[s,0,0],[0,1,0])
    }
  }
  function wood(c,w,h){
    const rand=rng(14)
    c.fillStyle='#f3ba74';c.fillRect(0,0,w,h)
    for(let i=0;i<1450;i++){
      const y=rand()*h,x=rand()*w
      c.lineWidth=.3+rand()**4*4
      c.strokeStyle=rand()>.5?'#904f1924':'#fff0ba4a'
      c.beginPath();c.moveTo(x-300,y)
      c.bezierCurveTo(x-170,y-7,x+85,y+rand()*18,x+285,y+1)
      c.stroke()
    }
  }
  function roofPattern(c,w,h){
    c.fillStyle='#9b341b';c.fillRect(0,0,w,h)
    const colors=['#cb3520','#dc4121','#ef5426','#dc3018'],rand=rng(95)
    for(let j=0;j<6;j++){
      for(let i=-1;i<=9;i++){
        const x=i*96+(j%2)*48,y=j*64
        c.fillStyle=colors[Math.floor(rand()*4)]
        c.beginPath();c.roundRect(x,y,94,112,18);c.fill()
        c.fillStyle='#fd8c52';c.fillRect(x+15,y+3,67,3)
      }
    }
  }
  function house(root,[w,h,d],item){
    const source=item.vertices.slice(0,15)
    const pts=Array.from({length:5},(_,i)=>new T.Vector2(source[i*3]*1000,source[i*3+1]*1000))
    const profile=new T.Shape(pts.map(p=>p.clone().multiplyScalar(.977)))
    const body=new T.ExtrudeGeometry(profile,{depth:d-1.5,bevelSize:.58,bevelThickness:.5,bevelSegments:4})
    body.translate(0,0,-d/2+.75)
    const grain=texture('beech',512,512,wood)
    const raw=new T.MeshStandardMaterial({map:grain,roughness:.61,color:0xffe1bc})
    const end=new T.MeshStandardMaterial({map:grain,roughness:.56})
    const v=body.attributes.position,uv=body.attributes.uv
    for(let i=0;i<v.count;i++){
      uv.setXY(i,(v.getX(i)+v.getZ(i)*.7)/w+.5,(v.getY(i)+24.15)/h)
    }
    grain.wrapS=grain.wrapT=T.RepeatWrapping
    part(root,body,[end,raw])
    const timber=material(0x9f4521,.01,.68),ivory=material(0xfff4d7,.01,.48)
    const blue=material(0x125356,.01,.48),glass=material(0x174456,.02,.34)
    const trim=material(0xb42d15,.03,.52)
    const tiles=texture('roof',864,384,roofPattern)
    // Use the actual roof slope and outward normals of the pentagonal collision mesh.
    for(let j=0;j<5;j++){
      const p=pts[j],q=pts[(j+1)%5],w2=p.distanceTo(q)
      const down=p.clone().sub(q).normalize(),n=vec(-down.y,down.x,0)
      const pos=vec((p.x+q.x)/2,(p.y+q.y)/2,0)
      const g=new T.Group()
      g.position.copy(pos)
      g.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(vec(0,0,1),vec(down.x,down.y,0),n))
      root.add(g)
      if(n.y>.5){
        part(g,rounded(d,w2+.2,1.5,.44),trim,0,0,-.55)
        plane(g,tiles,d-.62,w2-.52,[0,0,.225],[1,0,0],[0,1,0])
      }else if(n.y>-.7){
        for(const x of [-d*.22,d*.22]){
          part(g,rounded(12,15,1.2,.4),ivory,x,0,-.25)
          part(g,new T.BoxGeometry(10,13,.15),blue,x,0,.38)
          part(g,new T.BoxGeometry(.92,13,.2),ivory,x,0,.48)
          part(g,new T.BoxGeometry(10,.92,.2),ivory,x,0,.48)
        }
      }
    }
    for(const s of [-1,1]){
      const wall=new T.Group()
      wall.position.z=s*(d/2-.25)
      wall.rotation.y=s<0?PI:0
      root.add(wall)
      const rail=tile(34.8,3.8,1.1,.39)
      for(const k of [-1,1]){
        const beam=part(wall,rail,trim,k*13.52,18.31,.02)
        beam.rotation.z=-k*Math.atan2(20.63,28.5)
      }
      part(wall,new T.CircleGeometry(6,40),timber,0,11.3,.04)
      part(wall,new T.CircleGeometry(5.2,40),ivory,0,11.3,.12)
      part(wall,new T.CircleGeometry(4,40),glass,0,11.3,.2)
      part(wall,new T.BoxGeometry(.82,8,.22),ivory,0,11.3,.27)
      part(wall,new T.BoxGeometry(8,.82,.22),ivory,0,11.3,.27)
      part(wall,tile(14,20,2,.16),timber,0,-13.05,.01)
      part(wall,tile(12,19,1.65,.15),blue,0,-13.45,.24)
      part(wall,new T.SphereGeometry(.98,12,8),material(0xfbbd42,.3,.36),3.6,-14,.47)
      for(const k of [-1,1]){
        part(wall,tile(9,12,.8,.2),ivory,k*14,-5.1,.01)
        part(wall,new T.BoxGeometry(7.3,9.8,.1),glass,k*14,-5.1,.29)
        part(wall,new T.BoxGeometry(.85,10,.18),ivory,k*14,-5.1,.41)
        part(wall,new T.BoxGeometry(8,.85,.18),ivory,k*14,-5.1,.41)
        part(wall,new T.BoxGeometry(10,1.6,.53),trim,k*14,-11.3,.16)
      }
    }
  }
  const makers={cube,cylinder:soda,squareblock:milk,pentagon:house,sphere:tennis}
  function make(item,percent){
    const root=new T.Group()
    makers[item.family](root,item.dims,item)
    root.scale.setScalar(percent/100000)
    return root
  }
  return {make}
})()

function disposeVisual(group){
  const materials=new Set(),geometries=new Set()
  group.traverse(m=>{
    if(m.geometry)geometries.add(m.geometry)
    if(m.material)[].concat(m.material).forEach(mat=>materials.add(mat))
  })
  materials.forEach(m=>m.dispose())
  geometries.forEach(g=>g.dispose())
  group.removeFromParent()
}

function showVisual(item) {
  if(visual)disposeVisual(visual)
  visual=objectKind==='primitive'?primitive(item.family):everyday.make(item,state.percent)
  object.add(visual)
}

function meshFor(item) {
  const source=new T.BufferGeometry()
  source.setAttribute('position',new T.Float32BufferAttribute(item.vertices,3))
  source.setIndex(item.faces)
  const ratio=state.percent/100
  source.scale(ratio,ratio,ratio)
  const g=source.toNonIndexed()
  g.computeBoundingBox()
  g.computeVertexNormals()
  source.dispose()
  object.geometry.dispose()
  object.geometry=ghost.geometry=g
  showVisual(item)

  if(projection) {
    projection.geometry.dispose()
    projection.material.dispose()
    target.remove(projection)
  }
  // Use three great circles when a smooth sphere has no sharp edges.
  const wires=new T.EdgesGeometry(g,18)
  if(state.key.includes('sphere')){
    const points=[]
    g.computeBoundingSphere()
    for(let i=0;i<3;i++) for(let j=0;j<64;j++) for(let n of [j,j+1]) {
      const p=[0,0,0]
      p[(i+1)%3]=Math.cos(n*Math.PI/32)*g.boundingSphere.radius
      p[(i+2)%3]=Math.sin(n*Math.PI/32)*g.boundingSphere.radius
      points.push(...p)
    }
    wires.setAttribute('position',new T.Float32BufferAttribute(points,3))
  }
  projection=new T.LineSegments(wires,new T.LineBasicMaterial({color:0x008576,transparent:true,opacity:.92,depthTest:false}))
  projection.renderOrder=4
  target.add(projection)
}
let customView=false
function defaultCamera(family){
  const [az,el]=({pentagon:[1.56,.60],cylinder:[-.76,.55],squareblock:[-.47,.98],sphere:[-.85,.80]})[family]||[-.85,.83]
  yaw=az;pitch=el
}
function viewHome() {
  if(!state)return
  customView=false
  defaultCamera(catalog.items[state.key].family)
  scale=.252
  if(state)draw(true)
}
function draw(updatePreview=false) {
  if(!home)return
  const w=$('stage').clientWidth, h=$('stage').clientHeight
  if(!w||!h)return
  const sz=renderer.getSize(new T.Vector2())
  if(sz.x!==w||sz.y!==h)renderer.setSize(w,h,false)
  const half=scale*Math.max(1,.99*h/w)/2
  Object.assign(camera,{left:-half*w/h,right:half*w/h,top:half,bottom:-half})
  camera.position.set(Math.cos(pitch)*Math.cos(yaw),Math.cos(pitch)*Math.sin(yaw),Math.sin(pitch)).add(home)
  camera.lookAt(home)
  camera.updateProjectionMatrix()
  if(updatePreview===true)preview()
  renderer.render(scene,camera)
}
function put(group,p) {
  group.position.fromArray(p)
  group.quaternion.copy(quat(p))
}
function controls(canvas) {
  const rayAt=e=>{
    const rect=canvas.getBoundingClientRect()
    ray.setFromCamera({x:(e.clientX-rect.left)*2/rect.width-1,y:1-(e.clientY-rect.top)*2/rect.height},camera)
  }
  function pull(){
    if(!pointer?.anchor)return
    const grip=object.localToWorld(pointer.anchor.clone())
    // Lift in the camera direction on long pulls to clear the surrounding fingertips.
    const reach=pointer.cursor.clone().sub(pointer.start).clampLength(0,.17)
    const lift=Math.min(.064,Math.max(0,reach.length()-.045)*.9)
    const cursor=pointer.start.clone().add(reach).addScaledVector(pointer.plane.normal,-lift)
    send('drag',[...cursor.toArray(),...pointer.anchor.toArray()])
    pointer.sent=pointer.cursor.clone()
    line.children[0].position.copy(cursor)
    line.geometry.setFromPoints([grip,cursor])
    line.geometry.computeBoundingSphere()
    line.visible=true
    draw()
  }
  canvas.onpointerdown=e=>{
    if(!state||state.resetPending||pointer||e.button!==0)return
    rayAt(e)
    const hit=ray.intersectObject(object,false)[0]
    canvas.setPointerCapture(e.pointerId)
    pointer={id:e.pointerId,x:e.clientX,y:e.clientY,yaw,pitch}
    canvas.style.cursor='grabbing'
    if(hit && live) {
      pointer.start=hit.point.clone()
      pointer.anchor=object.worldToLocal(hit.point.clone())
      pointer.cursor=hit.point.clone()
      pointer.plane=new T.Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(vec()),hit.point)
    }
  }
  canvas.onpointermove=e=>{
    if(!state)return
    rayAt(e)
    if(!pointer){
      canvas.style.cursor=live&&ray.intersectObject(object,false).length?'move':'grab'
      return
    }
    if(pointer.id!==e.pointerId)return
    if(pointer.anchor){
      ray.ray.intersectPlane(pointer.plane,pointer.cursor)
      if(!pointer.tick){pull();pointer.tick=setInterval(pull,50)}
    }else{
      customView=true
      yaw=pointer.yaw-(e.clientX-pointer.x)*.008
      pitch=Math.max(-.4,Math.min(1.54,pointer.pitch+(e.clientY-pointer.y)*.008))
      draw(true)
    }
  }
  function release(e) {
    if(!pointer||(e?.pointerId!=null&&e.pointerId!==pointer.id))return
    if(pointer.tick){
      clearInterval(pointer.tick)
      if(e.type==='pointerup'&&!pointer.sent.equals(pointer.cursor))pull()
      send('release')
    }
    pointer=null;line.visible=false;canvas.style.cursor='grab';draw()
  }
  canvas.onlostpointercapture=canvas.onpointerup=canvas.onpointercancel=release
  window.addEventListener('blur',release)
  canvas.onwheel=e=>{
    e.preventDefault()
    scale=Math.max(.13,Math.min(.47,scale*Math.exp(e.deltaY*.001)))
    draw()
  }
}
const shapeNames={cube:'立方体',cylinder:'圆柱',squareblock:'方柱',pentagon:'五棱柱',sphere:'球体'}
let objectKind='primitive'
const realNames={cube:'三阶魔方',cylinder:'橙味汽水罐',squareblock:'盒装牛奶',pentagon:'木屋积木',sphere:'网球'}
const axes=['X','Y','Z']
const axisColors=['#d25a39','#008470','#416cc9']
let editMode='rotate', pendingChoice=null
function dimensions(item,percent=100) {
  return item.dims.map(n=>+(n*percent/100).toFixed(2)).join('×')
}
function showSize(key,percent) {
  const item=catalog.items[key]
  $('size').max=item.max
  $('size').value=percent
  $('size').style.setProperty('--fill',100*(percent-90)/(item.max-90)+'%')
  $('maxSize').textContent=item.max+'%'
  $('percent').textContent=percent+'%'
  $('original').disabled=percent===100
  $('sizeKind').textContent=percent===100?'训练尺寸':'自定义尺寸'
  $('sizeKind').classList.toggle('custom',percent!==100)
  $('dimensions').textContent=dimensions(item,percent)+' mm'
  $('size').setAttribute('aria-valuetext',percent+'% · '+$('dimensions').textContent)
  const test=percent===100?item:item.tested?.[percent]
  $('rates').hidden=!test
  $('unmeasured').hidden=!!test
  $('mass').textContent=(item.grams*(percent/100)**3).toFixed(1)+' g'
  $('mixed').textContent=test?rate(test.mixed):'—'
  $('full').textContent=test?rate(test.full):'—'
}
function buildSizes(shape,key) {
  $('shape').value=shape
  $('shapeName').textContent=shapeNames[shape]
  $('object').replaceChildren()
  for(const [k,item] of Object.entries(catalog.items)) {
    if(item.family===shape)$('object').add(new Option(dimensions(item),k))
  }
  if(key)$('object').value=key
}
function requestSize(percent) {
  const key=$('object').value
  showSize(key,percent)
  if(!pendingChoice && state?.key===key&&state.percent===percent)return
  pendingChoice={key,percent}
  send('object',percent===100?key:key+'@'+percent)
}
function chooseKind(kind){
  if(kind===objectKind)return
  objectKind=kind
  const real=kind==='real'
  const labels=real?realNames:shapeNames
  for(const button of document.querySelectorAll('[data-kind]')){
    button.setAttribute('aria-pressed',button.dataset.kind===kind)
  }
  $('shapeLabel').textContent=real?'选择物品':'选择形状'
  $('shapeName').hidden=!real
  for(const option of $('shape').options)option.text=labels[option.value]
  // Only change the rendering. No policy reset or new object request.
  if(state){
    showVisual(catalog.items[state.key])
    draw(true)
  }
}
function setupSizes(){
  for(const [name,label] of Object.entries(shapeNames))$('shape').add(new Option(label,name))
  for(const button of document.querySelectorAll('[data-kind]')){
    button.onclick=()=>chooseKind(button.dataset.kind)
  }
  buildSizes(catalog.items[catalog.default].family,catalog.default)
  showSize(catalog.default,100)
  $('shape').onchange=()=>{
    const shape=$('shape').value
    buildSizes(shape,shape==='cylinder'?'geo_cylinder_50x70':null)
    requestSize(100)
  }
  $('object').onchange=()=>requestSize(100)
  $('size').oninput=()=>showSize($('object').value,+$('size').value)
  $('size').onchange=()=>requestSize(+$('size').value)
  $('original').onclick=()=>requestSize(100)
}
function displayItem(item) {
  if(!pendingChoice||(pendingChoice.key===state.key&&pendingChoice.percent===state.percent)){
    pendingChoice=null
    if($('object').value!==state.key)buildSizes(item.family,state.key)
    showSize(state.key,state.percent)
  }
  home=pos(state.home).lerp(vec(-.055,-.016,.322),.57)
  trace.length=0
  const geometryKey=state.key+'@'+state.percent
  if(object.userData.geometryKey!==geometryKey){
    meshFor(item)
    object.userData.geometryKey=geometryKey
  }
  if(!customView)defaultCamera(item.family)
  if(scale==null)scale=.252
  draw()
}
function setMode(mode) {
  editMode=mode
  const rotating=mode==='rotate'
  $('rotate').setAttribute('aria-pressed',rotating)
  $('move').setAttribute('aria-pressed',!rotating)
  $('steps').replaceChildren()
  axes.forEach((letter,i)=>{
    const label=document.createElement('b')
    label.style.color=axisColors[i]
    label.textContent=letter
    $('steps').append(label)
    for(const sign of [-1,1]){
      const btn=document.createElement('button')
      btn.dataset.axis=letter
      btn.dataset.sign=sign
      btn.textContent=(sign>0?'+':'−')+(rotating?'15°':'5 mm')
      const desc=(rotating?'绕':'沿')+letter+' 轴'+(rotating?'旋转':'平移')+btn.textContent
      btn.title=desc
      btn.setAttribute('aria-label',desc)
      btn.onclick=()=>send('edit',[editMode,i,sign])
      $('steps').append(btn)
    }
  })
}
function axisMap(){
  const inv=camera.quaternion.clone().invert()
  $('axes').innerHTML=axes.map((letter,i)=>{
    const v=vec().setComponent(i,1).applyQuaternion(inv)
    const x=32+v.x*20, y=32-v.y*20
    return '<g stroke="'+axisColors[i]+'"><line x1="32" y1="32" x2="'+x+'" y2="'+y+'"/><circle cx="'+x+'" cy="'+y+'" r="2" fill="'+axisColors[i]+'"/><text x="'+(32+v.x*29)+'" y="'+(32-v.y*29)+'" fill="'+axisColors[i]+'">'+letter+'</text></g>'
  }).join('')
}
const labels=['起始位姿','目标 A','目标 B','目标 C']
function displayGoal() {
  const first=state.home
  const angle=Math.round(quat(first).angleTo(quat(state.goal))*180/Math.PI)
  const mm=(pos(first).distanceTo(pos(state.goal))*1000).toFixed(1)
  $('goalName').textContent=labels[state.index]||(state.index===-2?'自定义目标':'锁定位置')
  $('translation').textContent=mm+' mm'
  $('rotation').textContent=(state.index===2?'−':state.index===1?'+':'')+angle+'°'
  $('nextLabel').textContent='切换至'+labels[(Math.max(0,state.index)+1)%labels.length]
  preview()
}
// Draw the goal in the same view and with the same lights as the live grasp.
function preview() {
  const tile=$('preview')
  const scene2=new T.Scene()
  for(const light of scene.children.filter(v=>v.isLight)){
    const copy=light.clone()
    copy.position.sub(home)
    if(copy.target){
      copy.target.position.copy(light.target.position).sub(home)
      scene2.add(copy.target)
    }
    scene2.add(copy)
  }
  const piece=visual.clone()
  piece.quaternion.copy(quat(state.goal))
  piece.position.copy(pos(state.goal).sub(pos(state.home)))
  axisMap()
  scene2.add(piece)
  const view=camera.clone()
  if(!object.geometry.boundingSphere)object.geometry.computeBoundingSphere()
  const r=object.geometry.boundingSphere.radius+Math.max(.021,piece.position.length()+.001)
  Object.assign(view,{left:-r,right:r,top:r,bottom:-r})
  view.position.sub(home)
  view.updateProjectionMatrix()
  const size=renderer.getSize(new T.Vector2())
  const src=renderer.domElement
  const pixels=Math.min(tile.width,src.width,src.height)
  const edge=pixels/renderer.getPixelRatio()
  renderer.setViewport(0,0,edge,edge)
  renderer.setScissor(0,0,edge,edge)
  renderer.setScissorTest(true)
  renderer.render(scene2,view)
  const ctx=tile.getContext('2d')
  ctx.clearRect(0,0,tile.width,tile.height)
  ctx.drawImage(src,0,src.height-pixels,pixels,pixels,0,0,tile.width,tile.height)
  renderer.setScissorTest(false)
  renderer.setViewport(0,0,size.x,size.y)
}
function meters(s) {
  $('pos').textContent=s.p.toFixed(1)
  $('rot').textContent=s.r.toFixed(1)
  $('held').textContent=(Math.min(20,s.held)/20).toFixed(1)
  document.querySelector('.track i').style.width=Math.min(100,s.held*5)+'%'
  trace.push(s)
  if(trace.length>100)trace.shift()
  for (const [id,k] of [['posLine','p'],['rotLine','r']]) {
    const max=Math.max(13,...trace.map(f=>f[k]))
    $(id).setAttribute('d',trace.map((f,i)=>(i?'L':'M')+(i*96/Math.max(1,trace.length-1)).toFixed(2)+' '+(34-31*f[k]/max).toFixed(2)).join(' '))
  }
}
function update(s) {
  const reset=s.generation!==state?.generation
  const goalChanged=reset||s.index!==state.index||s.goal.some((v,i)=>v!==state.goal[i])
  state=s
  if(reset) displayItem(catalog.items[s.key])
  s.links.forEach((p,i)=>put(links[i],p))
  put(object,s.pose)
  put(target,s.goal)
  ghost.visible=s.p>10||s.r>10
  projection.visible=ghost.visible
  if(goalChanged)displayGoal()
  $('originLabel').textContent=s.limit?'已到边界':'相对起始'
  $('originLabel').classList.toggle('bound',s.limit)
  $('homeGoal').disabled=s.index===0
  draw()
  meters(s)
  $('pause').innerHTML=icon(s.paused||s.waiting?'play':'pauseIcon')
  const msg=$('message')
  msg.className=''
  const recovered=s.perturbed&&s.wasStable&&s.outside&&s.waiting
  if(s.resetPending){
    msg.className='bad'
    msg.textContent=s.dropped?'物体掉落 · 自动重置中':'恢复超时 · 自动重置中'
  } else if(s.paused) msg.textContent='已暂停'
  else if(s.dragging||s.force>0){
    msg.textContent=(s.dragging?'拖动中':'轻推中')+' · '+s.force.toFixed(1)+' N'
    msg.className='bad'
  } else if(s.restored){
    msg.className='bad'
    msg.textContent=(s.restored==='drop'?'掉落':'超时')+'后已自动重置 · '+(s.waiting?'已持稳':'追踪目标中')
  } else if(s.waiting){
    msg.className='good'
    msg.textContent=recovered?'策略已恢复':s.perturbed&&s.wasStable?'保持稳定':'已持稳'
    msg.textContent+=' · '+(s.elapsed/20).toFixed(2)+' s'
  } else if(s.held>0) msg.textContent='持稳中'
  else if(s.perturbed) msg.textContent='策略恢复中'
  else msg.textContent='向目标移动'
  $('help').textContent=s.restored||s.resetPending?'本次已触发自动重置，目标保持不变。此次重置不计为策略恢复。':
    s.dragging?'继续拖动可将物体拉出手掌。松手后立即撤力，策略会尝试恢复原目标。':
    s.elapsed>=400&&!s.waiting?'20 秒内未能持稳。可切换目标或重置抓握。':
    recovered?'物体曾超出容差。撤力后策略已将它带回目标，并连续持稳 1 秒。':
    s.index===-1?'已锁定当前位姿。拖动物体后松手，观察策略如何回到这里。':
    s.perturbed&&s.wasStable&&s.waiting?'物体在扰动中未超出容差。可以拖得更远些，观察恢复过程。':help
}
// GitHub Pages serves all visual assets. Only policy commands and live poses cross
// the secure socket. Direct local and temporary-tunnel visits use their own host.
const onPages=location.hostname==='linkerbot-org.github.io'
async function endpoint(latest=false) {
  if(!onPages) {
    return (location.protocol==='https:'?'wss://':'ws://')+location.host+'/live'
  }
  // A rotating relay can change while Pages is still building. Only consult
  // the published branch directly if the first connection could not start.
  const path=latest?'https://api.github.com/repos/linkerbot-org/Linker-GeneralDexS0/contents/endpoint.json?ref=gh-pages':
    'endpoint.json?v='+Math.floor(Date.now()/60000)
  const response=await fetch(path,{cache:'no-store',signal:AbortSignal.timeout(12000),
    headers:latest?{Accept:'application/vnd.github.raw+json'}:{}})
  if(!response.ok)throw Error('Route unavailable')
  const config=await response.json()
  if(config.expires && Date.now()>config.expires)throw Error('Expired endpoint')
  const url=new URL(config.socket)
  if(url.protocol!=='wss:'||url.username||url.password)throw Error('Missing secure socket')
  return url.href
}
const hint=document.querySelector('.hints b')
const liveControls=document.querySelectorAll('[data-live]')
const liveHint=hint.textContent
let live=false, recording, frameNumber=0, replayTimer, replayPaused=false
function resetDisplay(){
  pendingChoice=null
  state=null
  trace.length=0
  clearTimeout(replayTimer)
}
function playFrame(){
  if(live||!recording)return
  const f=recording[frameNumber]
  update(f)
  $('pause').innerHTML=icon(replayPaused?'play':'pauseIcon')
  $('message').textContent=replayNotice||'策略回放 · '+(f.waiting?'已持稳':'追踪目标中')
  $('help').textContent=replayHelp
  if(!replayPaused)replayTimer=setTimeout(()=>{
    frameNumber=(frameNumber+1)%recording.length
    playFrame()
  },f.waiting?850:50)
}
let replayHelp='', replayNotice='', previewRequest
function loadRecording(){
  return previewRequest??=fetch('preview.json').then(r=>{
    if(!r.ok)throw Error('Preview unavailable')
    return r.json()
  }).catch(err=>{previewRequest=null;throw err})
}
async function replay(reason=''){
  live=false
  liveControls.forEach(el=>el.inert=true)
  window.dispatchEvent(new Event('blur'))
  $('connection').className=''
  $('connection').textContent='回放'
  $('retry').textContent='开始交互'
  $('retry').hidden=false
  hint.textContent='策略回放'
  replayNotice=reason
  replayHelp=(reason?reason+'。':'')+'当前为策略回放。点击「开始交互」后可拖动物体、调整尺寸和目标位姿。'
  $('help').textContent=replayHelp
  $('message').textContent='正在加载回放'
  try{
    recording??=await loadRecording()
    if(live||socket)return
    resetDisplay()
    frameNumber=0
    replayPaused=matchMedia('(prefers-reduced-motion: reduce)').matches
    playFrame()
  }catch(err){
    $('message').textContent='回放加载失败，请重新连接'
    console.warn(err)
  }
}
// The first 24 poses are float32 values matching the physics buffers.
const frameDecoder=new TextDecoder()
function readFrame(data) {
  if(typeof data==='string')return JSON.parse(data)
  const pose=i=>Array.from(new Float32Array(data,28*i,7))
  const meta=JSON.parse(frameDecoder.decode(new Uint8Array(data,24*28)))
  meta.links=Array.from({length:21},(_,i)=>pose(i))
  meta.home=pose(21)
  meta.pose=pose(22)
  meta.goal=pose(23)
  return meta
}
async function connect(previousURL=null) {
  $('retry').hidden=true
  $('connection').textContent='正在连接'
  replayNotice='正在连接实时仿真…'
  $('message').textContent=replayNotice
  liveControls.forEach(el=>el.inert=true)
  let ws
  try{
    const url=new URL(await endpoint(previousURL!==null))
    url.searchParams.set('frames','f32')
    if(url.href===previousURL)return replay('实时服务暂时离线')
    ws=new WebSocket(url)
    ws.binaryType='arraybuffer'
  }catch{
    if(onPages&&previousURL===null)return connect('')
    return replay('实时服务暂未接入')
  }
  socket=ws
  const deadline=setTimeout(()=>{if(!live)ws.close()},25000)
  ws.onmessage=e=>{
    if(ws!==socket)return
    const frame=readFrame(e.data)
    if(typeof e.data!=='string' && ws.readyState===WebSocket.OPEN)ws.send('ack')
    if(!live){
      clearTimeout(deadline)
      resetDisplay()
      live=true
      liveControls.forEach(el=>el.inert=false)
      hint.textContent=liveHint
      $('connection').className='on'
      $('connection').textContent='实时仿真'
      $('retry').textContent='结束交互'
      $('retry').hidden=false
    }
    update(frame)
  }
  ws.onclose=e=>{
    clearTimeout(deadline)
    if(ws!==socket)return
    socket=null
    if(onPages&&!live&&previousURL===null&&e.code===1006)return connect(ws.url)
    const reason=e.code===4001?'实时仿真已满，请稍后重试':
      e.code===4003?'仿真正在启动，请稍后重试':
      e.code===4002?'长时间未操作，已释放控制权':'实时服务暂时离线'
    replay(reason)
  }
}
async function boot() {
  const json=async path=>(await fetch(path)).json()
  ;[catalog,model]=await Promise.all([json('catalog.json'),json('hand.json')])
  buildScene()
  setupSizes()
  setMode('rotate')
  $('rotate').onclick=()=>setMode('rotate')
  $('move').onclick=()=>setMode('move')
  $('homeGoal').onclick=()=>send('goal',0)
  $('retry').onclick=()=>{
    if(!live)return connect()
    const ws=socket
    socket=null
    ws.close(1000)
    replay()
  }
  $('reset').onclick=()=>{
    if(live)return send('reset')
    if(recording){resetDisplay();frameNumber=0;playFrame()}
  }
  $('pause').onclick=()=>{
    if(live)return send(state?.paused||state?.waiting?'resume':'pause')
    if(recording){clearTimeout(replayTimer);replayPaused=!replayPaused;playFrame()}
  }
  $('pin').onclick=()=>send('pin')
  $('pulse').onclick=()=>send('pulse')
  $('camera').onclick=()=>{if(state)viewHome()}
  $('next').onclick=()=>send('next')
  document.addEventListener('keydown',e=>{
    if(!live||e.ctrlKey||e.metaKey||e.altKey||e.repeat||['SELECT','INPUT'].includes(e.target.tagName))return
    if(pointer?.anchor)return
    if(e.target.tagName==='BUTTON'&&e.key===' ')return
    const op={n:'next',r:'reset',' ':'pulse'}[e.key.toLowerCase()]
    if(op) {
      e.preventDefault()
      send(op)
    }
  })
  // View-only gestures count as activity without modifying the simulation.
  let lastGesture=-Infinity
  function gesture(e){
    if(!live||!e.isTrusted||document.hidden)return
    if(e.type==='pointermove'&&!e.buttons)return
    const now=performance.now()
    if(now-lastGesture<1000)return
    lastGesture=now
    send('activity')
  }
  for(const type of ['pointerdown','pointermove','wheel','keydown','input']){
    document.addEventListener(type,gesture,{capture:true,passive:true})
  }
  connect()
  // A static initial pose keeps the hand visible during a slow WSS handshake.
  if(onPages)loadRecording().then(frames=>{
    if(live||state||!$('retry').hidden)return
    update(frames[0])
    $('message').textContent=replayNotice
    $('help').textContent='正在连接实时仿真，连接后即可拖动物体。'
  }).catch(()=>{})
}
boot().catch(err=>{
  $('message').className='bad'
  $('message').textContent='加载失败，请检查仿真服务和 WebGL 支持'
  console.error(err)
})
