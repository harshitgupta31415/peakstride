import {viewport} from './peakstride.mjs'
const canvas=document.getElementById('peaks-view'),ctx=canvas.getContext('2d')
const info=document.getElementById('peaks-info'),input=document.getElementById('peaks-file')
let file,active,frames=0,start=0,end
async function draw(){
  active?.abort()
  active=new AbortController()
  const signal=active.signal
  ctx.clearRect(0,0,canvas.width,canvas.height)
  if(!file)return
  try{
    const r=await viewport(file,{start,end,pixels:Math.min(1080,canvas.clientWidth||1080),signal})
    if(signal.aborted)return
    frames=r.frames
    end??=frames
    const bins=r.records.length/(4*r.channels),height=canvas.height/r.channels
    ctx.fillStyle='#ff443d'
    for(let i=0;i<bins;i++)for(let c=0;c<r.channels;c++){
      const j=(i*r.channels+c)*4,y=(c+.5)*height
      const lo=Number(r.records[j])*height/65536,hi=Number(r.records[j+1])*height/65536
      const x=(r.firstFrame+i*r.step-start)*canvas.width/(end-start)
      ctx.fillRect(x,y-hi,Math.max(1,r.step*canvas.width/(end-start)),Math.max(1,hi-lo))
    }
    info.textContent='Frames '+start+'–'+(end-1)+' of '+frames+' · '+r.channels+' channels · '+r.step+' frames per bin'
  }catch(e){if(!signal.aborted){info.textContent=e.message;frames=0}}
}
function move(key){
  if(!frames||!['+','=','-','Home','ArrowLeft','ArrowRight'].includes(key))return
  const width=end-start
  const span=key==='Home'?frames:key==='-'?Math.min(frames,2*width):
    ['+','='].includes(key)?Math.max(1,Math.floor(width/2)):width
  const delta=key==='ArrowLeft'?-Math.ceil(span/2):key==='ArrowRight'?Math.ceil(span/2):0
  start=Math.max(0,Math.min(frames-span,Math.floor(start+(width-span)/2+delta)))
  end=start+span
  draw()
  return true
}
input.onchange=()=>{
  file=input.files[0];frames=0;start=0;end=undefined
  info.textContent=file?'Loading…':'Choose a file to begin.'
  return draw()
}
canvas.onkeydown=e=>{if(move(e.key))e.preventDefault()}
for(const button of document.querySelectorAll('[data-view]'))button.onclick=()=>move(button.dataset.view)
