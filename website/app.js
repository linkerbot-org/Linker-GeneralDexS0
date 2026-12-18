'use strict'
const T = THREE, $ = id => document.getElementById(id)
const vec = (x=0,y=0,z=0) => new T.Vector3(x,y,z)
const pos = p => vec().fromArray(p)
const quat = p => new T.Quaternion(p[4],p[5],p[6],p[3]).normalize()
const icon = name => '<svg><use href="#'+name+'"/></svg>'
const rate = ([hits,n]) => (hits/n*100).toFixed(2)+'%'
let scene, camera, renderer, model, catalog, object, target, ghost, line, projection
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
  object=new T.Mesh(new T.BufferGeometry(),paintMaterial())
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
const paintMode={value:0}, extent={value:vec()}
function paintMaterial() {
  const m=material(0xffffff,.04,.36)
  m.vertexColors=true
  m.onBeforeCompile=s=>{
    Object.assign(s.uniforms,{extent,paintMode,palette:{value:paints}})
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
function meshFor(item) {
  const source=new T.BufferGeometry()
  source.setAttribute('position',new T.Float32BufferAttribute(item.vertices,3))
  source.setIndex(item.faces)
  const ratio=state.percent/100
  source.scale(ratio,ratio,ratio)
  const g=source.toNonIndexed()
  g.computeBoundingBox()
  g.boundingBox.getSize(extent.value).multiplyScalar(.5)
  g.computeVertexNormals()
  const mode=paintMode.value=state.key.includes('sphere')?3:state.key.includes('cylinder')?2:state.key.includes('pentagon')?1:0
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
  source.dispose()
  object.geometry.dispose()
  object.geometry=ghost.geometry=g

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
function viewHome() {
  yaw=-.85; pitch=.83; scale=.252; if(state){preview();draw()}
}
function draw() {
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
    const hit=ray.intersectObject(object)[0]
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
      canvas.style.cursor=live&&ray.intersectObject(object).length?'move':'grab'
      return
    }
    if(pointer.id!==e.pointerId)return
    if(pointer.anchor){
      ray.ray.intersectPlane(pointer.plane,pointer.cursor)
      if(!pointer.tick){pull();pointer.tick=setInterval(pull,50)}
    }else{
      yaw=pointer.yaw-(e.clientX-pointer.x)*.008
      pitch=Math.max(-.4,Math.min(1.54,pointer.pitch+(e.clientY-pointer.y)*.008))
      preview()
      draw()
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
const families={cube:'立方体',cylinder:'圆柱',squareblock:'方柱',pentagon:'五棱柱',sphere:'球体'}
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
function setupSizes(){
  for(const [name,label] of Object.entries(families))$('shape').add(new Option(label,name))
  buildSizes(catalog.items[catalog.default].family,catalog.default)
  showSize(catalog.default,100)
  $('shape').onchange=()=>{
    const shape=$('shape').value
    buildSizes(shape,shape==='cylinder'?'geo_cylinder_60x42':null)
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
  meshFor(item)
  if(yaw==null){yaw=-.85;pitch=.83;scale=.252}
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
  const piece=new T.Mesh(object.geometry,object.material)
  piece.quaternion.copy(quat(state.goal))
  piece.position.copy(pos(state.goal).sub(pos(state.home)))
  axisMap()
  scene2.add(piece)
  const view=camera.clone()
  object.geometry.computeBoundingSphere()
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
  projection.material.opacity=ghost.visible?.84:.19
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
async function endpoint() {
  if(!location.hostname.endsWith('.github.io')) {
    return (location.protocol==='https:'?'wss://':'ws://')+location.host+'/live'
  }
  const response=await fetch('endpoint.json',{cache:'no-store'})
  const url=new URL((await response.json()).socket)
  if(url.protocol!=='wss:'||url.username||url.password)throw Error('Missing secure socket')
  return url.href
}
const panel=document.querySelector('aside'), hint=document.querySelector('.hints b')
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
  $('message').textContent='策略回放 · '+(f.waiting?'已持稳':'追踪目标中')
  $('help').textContent=replayHelp
  if(!replayPaused)replayTimer=setTimeout(()=>{
    frameNumber=(frameNumber+1)%recording.length
    playFrame()
  },f.waiting?850:50)
}
let replayHelp=''
async function replay(reason){
  live=false
  panel.inert=true
  window.dispatchEvent(new Event('blur'))
  $('connection').className=''
  $('connection').textContent='回放'
  $('retry').hidden=false
  hint.textContent='策略回放'
  replayHelp=reason+'。当前播放预录的仿真轨迹，可旋转视角。连接后可拖动物体、调整尺寸和目标。'
  $('help').textContent=replayHelp
  $('message').textContent='正在加载回放'
  try{
    recording??=await (await fetch('preview.json')).json()
    if(live)return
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
async function connect() {
  $('retry').hidden=true
  $('connection').textContent='正在连接'
  panel.inert=true
  let ws
  try{
    const url=new URL(await endpoint())
    url.searchParams.set('frames','f32')
    ws=new WebSocket(url)
    ws.binaryType='arraybuffer'
  }catch{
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
      panel.inert=false
      hint.textContent=liveHint
      $('connection').className='on'
      $('connection').textContent='实时仿真'
    }
    update(frame)
  }
  ws.onclose=e=>{
    clearTimeout(deadline)
    if(ws!==socket)return
    socket=null
    const reason=e.code===4001?'其他访客正在操作，请稍后重试':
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
  $('retry').onclick=connect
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
  $('camera').onclick=viewHome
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
  connect()
}
boot().catch(err=>{
  $('message').className='bad'
  $('message').textContent='加载失败，请检查仿真服务和 WebGL 支持'
  console.error(err)
})
