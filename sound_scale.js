/* 夢の渋谷 — 店1軒＝音符1つ。録音・既存曲は使わない。
 * TEMPO=120、STEP=0.25秒（8分音符）。4歩ごとの強拍は今の和音へ寄せる。
 * 種類→音階の段: food=0, service=1, night=2, learning=3, shopping=4, leisure=5, other=6。
 * 店の間隔・位相・オクターブはseedと店番号で固定。1歩に近い順で最大3音。
 * API: new ShibuyaScale.Layer(engine,{seed}); tick(t,f,listener,gaze,key,chordMidis)
 * enabled / active（直近1.5秒の音名）/ dispose()。音はgates.shopsへ、響きも同じゲートへ。
 * ToneBankとNoteTrackerは目印scaleとも共有。既存モードでは生成しない。
 */
(function(G){
  'use strict';
  const TEMPO=120,STEP=60/TEMPO/2,LOOK=.1,TAU=2*Math.PI;
  const SHOP_GAIN_DB=14; // 店の音符だけの補正。音色バッファや目印には掛けない。
  const DEGREES={food:0,service:1,night:2,learning:3,shopping:4,leisure:5,other:6};
  const INTERVALS=[8,12,16,24,32];
  const NOTE_NAMES=['C','D♭','D','E♭','E','F','F♯','G','A♭','A','B♭','B'];
  const mod=(n,d)=>(n%d+d)%d,hz=n=>440*2**((n-69)/12);
  const name=midi=>NOTE_NAMES[mod(midi,12)]+(Math.floor(midi/12)-1);
  const degreeMidi=(key,d,base=60)=>base+key.tonic+12*Math.floor(d/7)+key.notes[mod(d,7)];
  const inKey=(key,midi)=>key.notes.includes(mod(midi-key.tonic,12));
  function chordNotes(key,chord){
    const notes=chord.filter(midi=>inKey(key,midi));
    return (notes.length?notes:[0,2,4].map(d=>degreeMidi(key,d))).slice().sort((a,b)=>a-b);
  }
  const closest=(notes,target)=>notes.reduce((best,n)=>Math.abs(n-target)<Math.abs(best-target)?n:best,notes[0]);
  const hash=n=>{n=Math.imul(n^(n>>>16),0x45d9f3b);n=Math.imul(n^(n>>>16),0x45d9f3b);return (n^(n>>>16))>>>0;};
  const rng=seed=>()=>{seed=seed+0x6D2B79F5|0;let n=Math.imul(seed^seed>>>15,1|seed);n=n+Math.imul(n^n>>>7,61|n)^n;return ((n^n>>>14)>>>0)/4294967296;};

  class ToneBank {
    constructor(ctx,seed){
      this.b={};this.reference={mallet:60,ep:60,bell:60,bass:36};
      const R=rng(seed^0x544f4e45),sr=ctx.sampleRate;
      for(const [tone,duration,decay] of [['mallet',.6,.14],['ep',1.6,.45],['bell',1.4,.32],['bass',.8,.22]]){
        const buffer=ctx.createBuffer(1,Math.ceil(duration*sr),sr),a=buffer.getChannelData(0);
        const f=hz(this.reference[tone]),color=.95+.1*R();let peak=0;
        for(let i=0;i<a.length;i++){
          const t=i/sr,p=TAU*f*t;
          const wave=tone==='mallet'?Math.sin(p)+.24*color*Math.sin(4*p)*Math.exp(-t/.055):
            tone==='ep'?Math.sin(p+1.3*color*Math.sin(2*p)*Math.exp(-t/.18)):
            tone==='bell'?Math.sin(p)+.22*color*Math.sin(2.76*p)*Math.exp(-t/.16):Math.sin(p)+.18*Math.sin(2*p);
          a[i]=wave*Math.exp(-t/decay)*Math.min(1,t/.004,(duration-t)/.025);peak=Math.max(peak,Math.abs(a[i]));
        }
        for(let i=0;i<a.length;i++)a[i]=a[i]/Math.max(peak,.001)*.8;
        this.b[tone]=buffer;
      }
    }
  }

  // 先読みで予約した音も、発音前に調が変わればその時刻の高さへ直す。
  // emitは発音時刻に達したtickで行う。Offlineでも未来の音名を先に表示しない。
  class NoteTracker {
    constructor(engine){this.engine=engine;this.pending=[];this.history=[];this.active=[];}
    add(event,update,cancel,owner){this.pending.push({event,update,cancel,owner});}
    cancel(owner,t){
      this.pending=this.pending.filter(item=>{if((owner!==null&&item.owner!==owner)||item.event.time<t-1e-7)return true;item.cancel(t);return false;});
    }
    tick(t,key,chord){
      const pending=[];
      for(const item of this.pending){
        if(item.event.time>=t-1e-7)item.update(key,chord);
        if(item.event.time<=t+1e-7){this.engine.emit(item.event);this.history.push(item.event);}else pending.push(item);
      }
      this.pending=pending;this.history=this.history.filter(n=>t-n.time<1.5);
      this.active=this.history.map(n=>({x:n.x,y:n.y,name:n.name,midi:n.midi,age:Math.max(0,t-n.time),source:n.source}));
    }
    clear(){this.pending=[];this.history=[];this.active=[];}
  }

  // 毎回のretuneは同じ予約時刻を上書き。基音も音名も同じMIDIから決める。
  function tune(rec,bank,tone,midi,at,amp,duration){
    const rate=2**((midi-bank.reference[tone])/12),length=Math.min(duration,bank.b[tone].duration/rate);
    rec.s.playbackRate.setValueAtTime(rate,at);rec.rate=rate;rec.end=at+length;
    rec.g.gain.cancelScheduledValues(at);rec.g.gain.setValueAtTime(amp,at);
    rec.g.gain.setValueAtTime(amp,at+Math.max(0,length-.025));rec.g.gain.linearRampToValueAtTime(0,rec.end);
    rec.s.stop(rec.end);
  }

  class Layer {
    constructor(engine,opt={}){
      this.engine=engine;this.ctx=engine.ctx;this.seed=(opt.seed??23)^0x5343414c;
      this.bank=new ToneBank(this.ctx,this.seed);this.notes=new NoteTracker(engine);
      this.nodes=[];this.sources=new Set();this.settings=new Map();this.previous=new Map();this.passing=new Map();this.lastPass=new Map();
      this.nextStep=null;this.active=[];this.enabled=true;this.disposed=false;
      this.output=this.node(this.ctx.createGain());this.output.connect(engine.gates.shops);
      // v3には店と共有できるConvolverがないため、この層だけに短い響きを作る。
      this.reverb=this.node(this.ctx.createConvolver());const sr=this.ctx.sampleRate,seconds=.8,R=rng(this.seed^0x524556);
      const impulse=this.ctx.createBuffer(2,Math.ceil(sr*seconds),sr);
      for(let c=0;c<2;c++){const a=impulse.getChannelData(c);let low=0;for(let i=0;i<a.length;i++){low+=((R()*2-1)-low)*.2;a[i]=low*Math.exp(-7*i/a.length)*Math.min(1,i/(sr*.008));}}
      this.reverb.buffer=impulse;this.wet=this.node(this.ctx.createGain());this.wet.gain.value=.12;
      this.wet.connect(this.reverb);this.reverb.connect(this.output);
    }
    node(n){this.nodes.push(n);return n;}
    setting(j){
      if(!this.settings.has(j)){
        const h=hash(j^this.seed),interval=INTERVALS[h%INTERVALS.length],oct=hash(h^0x4f4354)%4;
        this.settings.set(j,{interval,phase:hash(h^0x50484153)%interval,octave:oct===0?0:oct===3?2:1});
      }
      return this.settings.get(j);
    }
    play(at,sp,gaze,key,chord,strong,passing){
      const city=this.engine.city,type=city.bigNames[city.big[sp.j]]||'other',setting=this.setting(sp.j);
      const tone=['night','leisure'].includes(type)?'ep':['shopping','learning'].includes(type)?'bell':'mallet';
      const pitch=(k,c)=>{const midi=degreeMidi(k,(DEGREES[type]??6)+7*setting.octave,48);return strong?closest(chordNotes(k,c),midi):midi;};
      const focus=this.engine.focus(sp.a,gaze),nearby=focus>.5&&sp.d<24;
      const level=.17*sp.o/(1+(sp.d/10)**1.5)*(.14+.86*focus)*(nearby?1:.5)*10**(SHOP_GAIN_DB/20);
      const s=this.ctx.createBufferSource(),g=this.ctx.createGain(),toneFilter=this.ctx.createBiquadFilter(),pan=this.engine.spatial?this.engine.spatialPanner():this.ctx.createStereoPanner();
      s.buffer=this.bank.b[tone];s.playbackRate.value=2**((pitch(key,chord)-this.bank.reference[tone])/12);g.gain.value=level;
      toneFilter.type='lowpass';toneFilter.frequency.value=900+2900*focus;
      let position,send;
      if(this.engine.spatial){
        position=this.engine.spatialPosition(sp.a-gaze,sp.d);
        for(const axis of ['x','y','z'])pan['position'+axis.toUpperCase()].value=position[axis];
        const color=this.engine.distanceColor(sp.d);toneFilter.frequency.value*=color.tone;
        send=this.ctx.createGain();send.gain.value=color.wet;pan.connect(send);send.connect(this.wet);
      }else pan.pan.value=Math.sin(sp.a-gaze);
      s.connect(g);g.connect(toneFilter);toneFilter.connect(pan);pan.connect(this.output);if(!this.engine.spatial)pan.connect(this.wet);
      const rec={s,g,toneFilter,pan,send,end:at+1.6};this.sources.add(rec);
      const event={time:at,kind:'note',source:'shop',shop:sp.j,type,midi:0,name:'',x:city.sx[sp.j],y:city.sy[sp.j],distance:sp.d,level,strong,passing,...(this.engine.spatial?{position}:{})};
      const update=(k,c)=>{const midi=pitch(k,c);tune(rec,this.bank,tone,midi,at,level,1.6);event.midi=midi;event.name=name(midi);};
      s.start(at);update(key,chord);
      this.notes.add(event,update,t=>{g.gain.cancelScheduledValues(t);g.gain.setValueAtTime(0,t);s.stop(t);},Math.round(at/STEP));
      s.onended=()=>{for(const n of [s,g,toneFilter,pan])n.disconnect();if(send)send.disconnect();this.sources.delete(rec);};
    }
    scheduleStep(index,shops,gaze,key,chord){
      const at=index*STEP,strong=mod(index,4)===0;
      const chosen=shops.filter(sp=>{const s=this.setting(sp.j);return mod(index-s.phase,s.interval)===0||this.passing.get(sp.j)===index;}).slice(0,3);
      for(const sp of chosen)this.play(at,sp,gaze,key,chord,strong,this.passing.get(sp.j)===index);
    }
    tick(t,f,listener,gaze,key,chordMidis){
      if(this.disposed)return;
      const step=Math.floor((t+1e-7)/STEP),shops=f.shops.filter(sp=>sp.d<=45&&sp.o>0).slice().sort((a,b)=>a.d-b.d||a.j-b.j).slice(0,24);
      if(this.nextStep===null)this.nextStep=Math.ceil((t-1e-7)/STEP);
      this.nextStep=Math.max(this.nextStep,Math.ceil((t-1e-7)/STEP));
      if(!this.enabled){this.notes.cancel(null,t);this.previous.clear();this.passing.clear();this.nextStep=Math.floor((t+LOOK)/STEP)+1;}
      else{
        const previous=new Map(),rebook=new Set();
        for(const sp of shops){
          const old=this.previous.get(sp.j);previous.set(sp.j,{distance:sp.d,approaching:!old||sp.d<old.distance||sp.d===old.distance&&old.approaching});
          if(old?.approaching&&sp.d>old.distance&&old.distance<=12&&t-(this.lastPass.get(sp.j)??-Infinity)>=8&&!this.passing.has(sp.j)){
            this.passing.set(sp.j,step+1);if(step+1<this.nextStep)rebook.add(step+1);
          }
        }
        this.previous=previous;
        for(const [j,due] of this.passing)if(!previous.has(j)||due*STEP<t-1e-7)this.passing.delete(j);
        // 先読み済みの「次の歩」で通りすぎを検出したら、その歩を近い順の最大3店で組み直す。
        for(const index of rebook){this.notes.cancel(index,t);this.scheduleStep(index,shops,gaze,key,chordMidis);}
        while(this.nextStep*STEP<=t+LOOK+1e-7){
          this.scheduleStep(this.nextStep++,shops,gaze,key,chordMidis);
        }
      }
      this.notes.tick(t,key,chordMidis);this.active=this.notes.active;
      for(const note of this.notes.history)if(note.passing)this.lastPass.set(note.shop,note.time);
    }
    dispose(){
      if(this.disposed)return;this.disposed=true;
      for(const rec of this.sources){try{rec.s.stop();}catch{}for(const n of [rec.s,rec.g,rec.toneFilter,rec.pan])n.disconnect();if(rec.send)rec.send.disconnect();}
      this.sources.clear();for(const n of this.nodes)n.disconnect();this.nodes=[];this.notes.clear();this.active=[];
    }
  }
  G.ShibuyaScale={Layer,DEGREES,TEMPO,STEP,LOOK,SHOP_GAIN_DB,ToneBank,NoteTracker,degreeMidi,chordNotes,name,tune};
})(typeof window!=='undefined'?window:globalThis);
