let call = null;
function signal(kind, payload, c = call) {
  if (c) socket.emit('call signal', {kind,payload,room:c.room,to:c.peer,video:c.video});
}
window.stopCall = (notify = true) => {
  const c = call; if (!c) return;
  if (notify && c.peer) signal('end');
  call = null; clearTimeout(c.timer); c.pc?.close();
  c.stream?.getTracks().forEach(t => t.stop());
  $('remoteVideo').srcObject = $('localVideo').srcObject = null;
  $('callBox').hidden = $('acceptCall').hidden = true;
};
async function prepare(c) {
  const media = await navigator.mediaDevices.getUserMedia({audio:true,video:c.video});
  if (call !== c) { media.getTracks().forEach(t=>t.stop()); return false; }
  c.stream=media;
  const pc=c.pc=new RTCPeerConnection({iceServers:[{urls:'stun:stun.l.google.com:19302'}]});
  media.getTracks().forEach(t=>pc.addTrack(t,media));
  if(c.video) $('localVideo').srcObject=media;
  pc.ontrack=e=>{if(call===c) $('remoteVideo').srcObject=e.streams[0];};
  pc.onicecandidate=e=>{if(!e.candidate || call!==c)return; if(c.peer) signal('ice',e.candidate.toJSON(),c); else c.out.push(e.candidate.toJSON());};
  pc.onconnectionstatechange=()=>{if(call===c && pc.connectionState==='connected'){clearTimeout(c.timer);$('callInfo').textContent='Zəng qoşuldu';} if(call===c && pc.connectionState==='failed'){window.stopCall();alert('Zəng bağlantısı alınmadı');}};
  return true;
}
function show(c, text){call=c;c.out=[];c.in=[];$('callBox').hidden=false;$('callInfo').textContent=text;c.timer=setTimeout(()=>{if(call===c)window.stopCall();},45000);}
async function start(video){
  if(call || !currentRoom || !socket?.connected)return;
  const c={room:currentRoom.id,video};show(c,'Cavab gözlənilir…');
  try {if(!await prepare(c))return; await c.pc.setLocalDescription(await c.pc.createOffer());if(call===c)signal('offer',c.pc.localDescription,c);}
  catch {if(call===c){window.stopCall();alert('Kamera və mikrofon icazələrini yoxla');}}
}
window.handleCall=async d=>{
  if(d.kind==='offer' && !call && currentRoom?.id===d.room){show({room:d.room,peer:d.from,video:d.video,offer:d.payload},d.video?'Gələn video zəng':'Gələn səsli zəng');$('acceptCall').hidden=false;return;}
  const c=call;if(!c || c.room!==d.room)return;
  try {
    if(d.kind==='answer' && !c.peer && c.pc){c.peer=d.from;await c.pc.setRemoteDescription(d.payload);for(const x of c.in.filter(x=>x.from===c.peer))await c.pc.addIceCandidate(x.payload);for(const x of c.out)signal('ice',x,c);}
    else if(d.kind==='ice' && (!c.peer || c.peer===d.from)){if(c.pc?.remoteDescription)await c.pc.addIceCandidate(d.payload);else c.in.push(d);}
    else if(d.kind==='end' && c.peer===d.from)window.stopCall(false);
  }catch{if(call===c)window.stopCall();}
};
$('acceptCall').onclick=async()=>{
  const c=call;if(!c?.offer)return;$('acceptCall').hidden=true;
  try{if(!await prepare(c))return;await c.pc.setRemoteDescription(c.offer);for(const x of c.in)await c.pc.addIceCandidate(x.payload);await c.pc.setLocalDescription(await c.pc.createAnswer());if(call===c)signal('answer',c.pc.localDescription,c);}
  catch{if(call===c){window.stopCall();alert('Zəngə qoşulmaq alınmadı');}}
};
$('voiceCall').onclick=()=>start(false);$('videoCall').onclick=()=>start(true);$('endCall').onclick=()=>window.stopCall();
$('backBtn').addEventListener('click',()=>window.stopCall());
for(const [button,input] of [['takePic','picCapture'],['takeClip','clipCapture']]){
  $(button).onclick=()=>$(input).click();$(input).onchange=$('fileInput').onchange;
}
