/* 渋谷を聴く v3 — ノイズの質感を残し、見る先と歩く時間で音が入れ替わる。
 *
 * パターン表
 * fut      ふっと       視線は2〜5秒ごと。12〜30秒ほど間をあけ、通りのメロディの切れはし。
 * hakkiri  はっきり     futと同じ共通音。通り固有の原形と変化を、長い終わりと休みで歌う。
 * oshiyose 押し寄せる   視線は1〜2秒ごと。共鳴2つを見た先の調へ。店の句にも見た先の通りを混ぜる。
 * onkai    音階         futと同じ視線。店は120BPMの音符、空・人は-9dB。物の音・店の句は鳴らさない。
 * 共通: 主音・メロディの原形・和音の順番は通りに固定。歩く間だけ6〜10秒ごとに和音を進める。
 * 場所の旋法: 地下・屋内=フリギア、天空率15%未満の地上=エオリア、65%以上=リディア。
 *
 * 店の対応: food=食器、night=グラス、shopping=ドアベル、service=はさみ、
 * leisure=ゲーム、learning=鉛筆、other=受付の鍵。音程のある素材は音階に合わせる。
 *
 * 先にsound_engine.jsを読む。Cityの材料探しだけを借り、v2には依存しない。
 * 音階版ではsound_scale.jsもsound_marks.jsと同じく、このファイルより前に読む。
 * new ShibuyaSoundV3.Engine(ctx, city, {pattern:'fut', seed:23, intro:true})
 * tick(t, {x,y,heading,edge,moving,gaze?}, hour, look)
 * gazeは北から右回りのラジアン。指定時は自動の視線を止め、その値を使う。
 * setLayer / startIntro / onIntro はv2と同じ。onEventで視線・調・店・旋律を知らせる。
 * f.gaze, f.key, f.street, f.levels が表示・記録用。f.levelsは制御値で、実測音量ではない。
 * 目印（opt.marks）はsound_marks.jsの独立した乱数と時計（opt.clock）で鳴らす。
 * opt.marks: null / real / memory / beacon / spot / mix（混ぜる）/ scale（音階）。
 * onkaiは店のShibuyaScale.Layerを自動で作る。f.notesに店と目印の直近1.5秒の音名をまとめる。
 * mixはMARK_MIXに従いmemoryとrealの2層。opt.markOnlyは種類名1つ・配列・nullで絞る。
 * 目印は通常は道幅処理の後、spatial:trueでは前に加え、layers.marksでも測定できる。
 * spotでは空・人・店・旋律をduckする。marks未指定なら従来の音・出来事のまま。
 */
(function (G) {
  "use strict";
  // 立体音だけの定数。距離減衰は既存の音量式に任せる。
  const SPATIAL = Object.freeze({earHeight:1.6, sourceHeight:1.5, minDistance:1,
    colorDistance:80, toneLoss:0.35, wetBoost:0.75, shopSend:0.04});
  const REFLECTION = Object.freeze({speed:343, minDelay:0.005, maxDelay:0.15,
    gain:0.18, cutoff:3000, angle:70*Math.PI/180, distance:2, near:20, smoothing:0.12, delaySmoothing:1.0});
  const TAU = Math.PI * 2;
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  const angle = v => Math.atan2(Math.sin(v), Math.cos(v));
  const midiHz = n => 440 * 2 ** ((n - 69) / 12);
  const hash = s => { let h = 2166136261; for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };
  const PATTERNS = Object.freeze({
    fut: {name:'ふっと', gazeMin:2, gazeMax:5, melody:0, side:0},
    hakkiri: {name:'はっきり', gazeMin:2, gazeMax:5, melody:0.16*10**(2/20), side:0},
    oshiyose: {name:'押し寄せる', gazeMin:1, gazeMax:2, melody:0, side:1},
    onkai: {name:'音階', gazeMin:2, gazeMax:5, melody:0, side:0}
  });
  const MODES = Object.freeze({
    lydian:{name:'リディア', notes:[0,2,4,6,7,9,11]}, ionian:{name:'イオニア', notes:[0,2,4,5,7,9,11]},
    dorian:{name:'ドリア', notes:[0,2,3,5,7,9,10]}, aeolian:{name:'エオリア', notes:[0,2,3,5,7,8,10]},
    phrygian:{name:'フリギア', notes:[0,1,3,5,7,8,10]}
  });
  const NOTE_NAMES = ['C','D♭','D','E♭','E','F','F♯','G','A♭','A','B♭','B'];
  const modeFor = (sky, crowd) => sky > 0.65 && crowd < 45 ? 'lydian' : sky > 0.48 && crowd < 65 ? 'ionian' : sky < 0.22 || crowd > 110 ? 'phrygian' : sky < 0.36 || crowd > 65 ? 'aeolian' : 'dorian';
  const keyInfo = (id, name, sky, crowd, cx, cy) => {
    // 北を区切り（0度）とし、北から右回りに30度ずつ、C G D A E B F♯ D♭ A♭ E♭ B♭ F。
    // 方角は道の中心だけから決める。来た道・視線・再生開始位置では変えない。
    const bearing=(Math.atan2(cx,cy)+TAU)%TAU,sector=Math.floor(bearing/(TAU/12))%12;
    const tonic=sector*7%12,mode=modeFor(sky,crowd);
    return {id,name,tonic,mode,notes:MODES[mode].notes,label:NOTE_NAMES[tonic]+' '+MODES[mode].name,sector,cx,cy};
  };
  const segmentDistance = (x,y,ax,ay,bx,by) => {
    const dx=bx-ax,dy=by-ay,u=clamp(((x-ax)*dx+(y-ay)*dy)/(dx*dx+dy*dy||1));
    return Math.hypot(x-ax-u*dx,y-ay-u*dy);
  };

  // 名前のない歩道は60m以内の名前付きの道を借りる。線分までの距離で探す。
  // 天空率・混雑の代表値は道全体の固定集計。時刻ごとに基準の調が揺れないようにする。
  class StreetKeys {
    constructor(city) {
      this.city=city; this.L=city.L; this.grid=new Map(); this.groups=new Map(); this.cells=new Map();this.motifs=new Map();
      const L=this.L;
      for(let e=0;e<L.a.length;e++) {
        const a=L.a[e],b=L.b[e],ax=L.nodes[2*a],ay=L.nodes[2*a+1],bx=L.nodes[2*b],by=L.nodes[2*b+1];
        const name=L.names[L.nm[e]], cell=Math.floor((ax+bx)/300)+','+Math.floor((ay+by)/300);
        const stats=(map,id) => { if(!map.has(id))map.set(id,{sky:0,crowd:0,w:0,points:new Set()}); const s=map.get(id),w=Math.max(1,L.L[e]);
          s.sky+=L.sky[e]/100*w; s.crowd+=city.crowd(e,19)*w; s.w+=w;s.points.add(a);s.points.add(b); };
        if(!L.sw[e])stats(this.cells,cell);
        if(!name)continue;
        stats(this.groups,name);
        for(let x=Math.floor(Math.min(ax,bx)/100);x<=Math.floor(Math.max(ax,bx)/100);x++)
          for(let y=Math.floor(Math.min(ay,by)/100);y<=Math.floor(Math.max(ay,by)/100);y++) {
            const k=x+','+y;if(!this.grid.has(k))this.grid.set(k,[]);this.grid.get(k).push(e);
          }
      }
      // 分岐点を何度も数えず、その名前を持つ道の点を1点ずつ平均する。
      for(const g of this.groups.values()){
        g.cx=0;g.cy=0;for(const n of g.points){g.cx+=L.nodes[n*2];g.cy+=L.nodes[n*2+1];}
        g.cx/=g.points.size;g.cy/=g.points.size;
      }
    }
    motif(key) {
      key=key.base||key; // 場所の旋法を原形の保存先へ混ぜない。
      if(!this.motifs.has(key.id))this.motifs.set(key.id,makeStreetMotif(key));
      return this.motifs.get(key.id);
    }
    resolve(x,y,edge=-1) {
      const L=this.L; let name=edge>=0 ? L.names[L.nm[edge]] : '', borrowed=false;
      if(!name) {
        let best=60; const seen=new Set();
        for(let cx=Math.floor((x-60)/100);cx<=Math.floor((x+60)/100);cx++)
          for(let cy=Math.floor((y-60)/100);cy<=Math.floor((y+60)/100);cy++)
            for(const e of this.grid.get(cx+','+cy)||[]) {
              if(seen.has(e))continue;seen.add(e);
              const a=L.a[e],b=L.b[e],d=segmentDistance(x,y,L.nodes[2*a],L.nodes[2*a+1],L.nodes[2*b],L.nodes[2*b+1]);
              if(d<best){best=d;name=L.names[L.nm[e]];borrowed=true;}
            }
      }
      const cell=Math.floor(x/150)+','+Math.floor(y/150), s=(name?this.groups.get(name):this.cells.get(cell))||{sky:0.4,crowd:30,w:1};
      return {...keyInfo(name?'road:'+name:'cell:'+cell,name||'名前のない道（150m区画）',s.sky/s.w,s.crowd/s.w,
        name?s.cx:(Math.floor(x/150)+0.5)*150,name?s.cy:(Math.floor(y/150)+0.5)*150),borrowed};
    }
  }
  const maps=new WeakMap();
  const keysFor=city => {if(!maps.has(city))maps.set(city,new StreetKeys(city));return maps.get(city);};

  class Gaze {
    constructor(seed,pattern){this.R=rng(seed);this.pattern=pattern;this.next=0;this.from=0;this.target=0;this.start=0;this.duration=0.3;this.current=null;this.manual=false;}
    value(t){const u=clamp((t-this.start)/this.duration),s=u*u*(3-2*u);return this.from+angle(this.target-this.from)*s;}
    tick(t,listener,f) {
      if(Number.isFinite(listener.gaze)){this.current=listener.gaze;this.manual=true;return {gaze:this.current,changed:false};}
      if(this.current===null||this.manual){this.from=this.target=this.current??listener.heading??0;this.start=t;this.next=t;this.manual=false;}
      this.current=this.value(t);let changed=false;
      if(t+1e-7>=this.next) {
        const bins=Array.from({length:12},(_,i)=>{const a=(listener.heading||0)+i*TAU/12;
          const k=((Math.round(a/TAU*72)%72)+72)%72,sky=f.covered?0:Math.cos(f.hz[k]*Math.PI/180)**2;
          return {a,sky,people:0,shops:0};});
        const bin=a=>((Math.round(angle(a-(listener.heading||0))/TAU*12)%12)+12)%12;
        let last=0;
        for(let j=0;j<f.q.cum.length;j++){bins[bin(f.q.a[j])].people+=f.q.cum[j]-last;last=f.q.cum[j];}
        for(const s of f.shops)bins[bin(s.a)].shops+=s.o/(1+s.d/15);
        const maxP=Math.max(1,...bins.map(b=>b.people)),maxS=Math.max(1,...bins.map(b=>b.shops));
        const weights=bins.map(b=>(0.12+b.sky*0.8+b.people/maxP+b.shops/maxS)*
          (0.35+0.65*(1+Math.cos(b.a-(listener.heading||0)))/2)*
          (Math.abs(angle(b.a-this.target))<0.6?0.04:1));
        let n=this.R()*weights.reduce((a,b)=>a+b,0),idx=0;
        for(;idx<weights.length-1&&n>weights[idx];idx++)n-=weights[idx];
        this.from=this.current;this.target=bins[idx].a+(this.R()-0.5)*0.24;this.start=t;this.duration=0.2+0.2*this.R();
        this.next=t+this.pattern.gazeMin+this.R()*(this.pattern.gazeMax-this.pattern.gazeMin);changed=true;
      }
      this.current=this.value(t);return {gaze:this.current,changed,target:this.target};
    }
  }
  const KEYS = ["sky", "crowd", "shops"];
  const SHOP_SOUNDS = Object.freeze({
    food: {label: "飲食", sound: "カップと食器"},
    night: {label: "夜の店", sound: "グラス"},
    shopping: {label: "買い物", sound: "ドアベル"},
    service: {label: "サービス", sound: "はさみ"},
    leisure: {label: "娯楽", sound: "ゲームの電子音"},
    learning: {label: "学び", sound: "鉛筆と紙"},
    other: {label: "その他", sound: "受付の鍵"}
  });
  function rng(seed) {
    return () => {
      seed = seed + 0x6D2B79F5 | 0;
      let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  // 通りの名前（名前がなければ区画）専用の乱数。再生用seedとは切り離す。
  // 形は音階上の段数。最高音は1回、4度・5度の跳びの後は逆へ1段戻る。
  function makeStreetMotif(key) {
    const motifSeed=hash('street-melody:'+key.id),R=rng(motifSeed),shapes=[
      [0,1,5,4,3,2], [0,1,1,4,3,2], [5,4,0,1,2,0],
      [0,1,2,5,4,3,2], [5,4,3,0,1,1,0], [0,0,1,4,3,2],
      [0,2,5,4,3,2], [5,4,1,2,1,0], [0,1,1,4,3,2,1], [6,5,4,1,2,2,1,0]
    ];
    const scale=[],chord=[];
    for(let n=60;n<=84;n++){
      const degree=key.notes.indexOf((n-key.tonic+120)%12);
      if(degree>=0)scale.push(n);if([0,2,4].includes(degree))chord.push(n);
    }
    // 名前のハッシュの上位と下位を混ぜ、形・音域・リズムをそれぞれ名前から決める。
    const first=((motifSeed^(motifSeed>>>16))>>>0)%shapes.length,anchor=69+Math.floor(R()*5);
    let shape,voicings=[];
    for(let attempt=0;attempt<shapes.length&&!voicings.length;attempt++){
      shape=shapes[(first+attempt)%shapes.length];
      for(let base=0;base+Math.max(...shape)<scale.length;base++){
        const notes=shape.map(d=>scale[base+d]),jumps=notes.slice(1).map((n,i)=>n-notes[i]);
        if(!chord.includes(notes.at(-1))||jumps.some(d=>Math.abs(d)>4&&![5,7].includes(Math.abs(d))))continue;
        const score=notes.filter(n=>n<64||n>79).length*5+Math.abs(notes.reduce((a,b)=>a+b,0)/notes.length-anchor);
        voicings.push({notes,score});
      }
    }
    voicings.sort((a,b)=>a.score-b.score);
    const gaps=shape.map((_,i)=>i===shape.length-1?1.75:(i%3===0?1:0.75));
    if(shape.length>=7)gaps[2]=1.5;
    const short=1+Math.floor(R()*(shape.length-2));if(gaps[short]<1.5)gaps[short]=0.5;
    const street=key.id.startsWith('cell:')?key.name+' '+key.id.slice(5):key.name;
    return {street,id:key.id,key,shape:shape.slice(),notes:voicings[0].notes.slice(),gaps,voicings:voicings.map(v=>v.notes)};
  }

  // 音階上の段数なら、主音を動かさずに場所の旋法へ同じ形を移せる。
  const degreeMidi=(key,d)=>60+key.tonic+12*Math.floor(d/7)+key.notes[(d%7+7)%7];
  const midiDegree=(key,n)=>Math.floor((n-60-key.tonic)/12)*7+key.notes.indexOf((n-key.tonic+120)%12);
  const progressionFor=id=>{
    const h=hash('street-chords:'+id),choices=[[0,3,6,2],[0,5,3,4],[0,3,4],[0,2,3,4]];
    return {degrees:choices[h%choices.length],seconds:6+(h>>>8)%5};
  };
  const chordName=(key,d)=>{
    const third=degreeMidi(key,d+2)-degreeMidi(key,d),fifth=degreeMidi(key,d+4)-degreeMidi(key,d);
    const name=['I','II','III','IV','V','VI','VII'][d];
    return (third===3?name.toLowerCase():name)+(fifth===6?'°':'');
  };

  // 変化形を音域と跳びの決まりに収める。最大8音、候補は各段64個まで。
  // 最後の1音は発音時の和音で決めるので、その手前に安全な着地点を用意する。
  const contour=notes=>notes.slice(1).map((n,i)=>Math.sign(n-notes[i])).join(',');
  function fitMelody(target,key,locked=0,avoidContour=null,avoidBody=null) {
    const scale=[];for(let n=60;n<=84;n++)if(key.notes.includes((n-key.tonic+120)%12))scale.push(n);
    let states=[{notes:[],cost:0}];
    for(let i=0;i<target.length-1;i++){
      const next=[];
      for(const s of states)for(const n of (i<locked?[target[i]]:scale)){
        if(n<60||n>84||!scale.includes(n))continue;
        const last=s.notes.at(-1),before=s.notes.at(-2),d=n-last,incoming=last-before;
        if(i&&Math.abs(d)>4&&![5,7].includes(Math.abs(d)))continue;
        if(i>1&&Math.abs(incoming)>4&&!(d*incoming<0&&Math.abs(d)<=2))continue;
        const notes=[...s.notes,n],peak=Math.max(...notes);
        if(i===target.length-2&&(n<64||n>peak-2||Math.abs(d)>4||notes.filter(v=>v===peak).length!==1))continue;
        if(i===target.length-2&&contour(notes)===avoidContour)continue;
        if(i===target.length-2&&notes.join(',')===avoidBody)continue;
        const wanted=target[i]-target[i-1],cost=s.cost+Math.abs(n-target[i])*3+
          (i&&Math.sign(d)!==Math.sign(wanted)?2:0)+(n<64||n>79?1:0);
        next.push({notes,cost});
      }
      next.sort((a,b)=>a.cost-b.cost);states=next.slice(0,64);
      if(!states.length)return null;
    }
    // 仮の終止。実際の発音時にも、その瞬間の和音へ合わせ直す。
    const winner=states[0];return [...winner.notes,target.at(-1)];
  }

  class Engine {
    constructor(ctx, city, opt = {}) {
      this.ctx = ctx; this.city = city; this.random = rng(opt.seed ?? 23);
      this.spatial = opt.spatial === true;
      this.pattern = PATTERNS[opt.pattern || 'fut'];
      if(!this.pattern)throw new Error('知らないパターン: '+opt.pattern);
      this.isScale=opt.pattern==='onkai';
      if((this.isScale||opt.marks==='scale')&&!G.ShibuyaScale)throw new Error('音階にはsound_scale.jsが必要です');
      this.onEvent=opt.onEvent||null;this.map=keysFor(city);this.gaze=new Gaze((opt.seed??23)^0x5263,this.pattern);
      this.shopR=rng((opt.seed??23)^0x9137);this.usedShops=new Map();this.previousPitch=null;
      this.currentKey=null;this.lastKeyTime=-Infinity;this.pendingKey=null;this.pendingAt=0;
      this.chordIndex=0;this.chordElapsed=0;this.harmonyTime=ctx.currentTime;this.wasWalking=false;this.lastShopTime=-Infinity;
      this.sideKey=null;this.sideAt=-Infinity;this.sideVersion=0;this.sideSignature=null;
      // 句と旋律の乱数は、素材・店・視線とは完全に分ける。
      this.phraseR=rng((opt.seed??23)^0x3548);this.melodyR=rng((opt.seed??23)^0x7195);
      this.nextPhrase=ctx.currentTime+2;this.lastPhraseAt=ctx.currentTime;this.phraseCue=0;this.phrase=null;this.phraseSerial=0;this.phrasePitch=null;
      this.melodyPhrase=null;this.melodySerial=0;this.melodyPitch=null;this.melodyNext=ctx.currentTime+2;
      this.lastMelodyAt=ctx.currentTime;this.melodyEnd=ctx.currentTime;this.melodyCue=0;this.lastMotif=null;this.melodyStreet=null;this.melodyVisitCount=0;this.keyGlide=0.65;
      this.placeCue={serial:0,time:-Infinity};this.placeState=null;
      this.spaceCovered=null;this.spaceSky=0;this.spaceTransition=null;this.tuneTransition=null;
      this.mute = Object.assign({sky: false, crowd: false, shops: false}, opt.mute);
      this.onIntro = opt.onIntro || null; this.onShop = opt.onShop || null;
      this.introStart = opt.intro === false ? null : ctx.currentTime;
      this.introStage = -1; this.nextShop = ctx.currentTime + 0.25; this.shopIndex = 0;
      this.sources = new Set(); this.nodes = []; this.values = new Map(); this.first = true;
      this.disposed = false; this.f = null;
      this.markPattern=opt.marks||null;this.clock=Number.isFinite(opt.clock)?opt.clock:0;
      if(this.markPattern&&(!G.ShibuyaMarks||(this.markPattern==='mix'?!G.ShibuyaMarks.MARK_MIX:!G.ShibuyaMarks.MARK_PATTERNS[this.markPattern])))throw new Error('sound_marks.jsと目印の指定を確認してください');
      this.build(opt.out || ctx.destination);
      if(this.markPattern==='mix'){
        const only=opt.markOnly==null?null:Array.isArray(opt.markOnly)?opt.markOnly:[opt.markOnly];
        if(only!==null)for(const kind of only){
          if(!Object.prototype.hasOwnProperty.call(G.ShibuyaMarks.MARKS,kind))throw new Error('知らない目印の種類: '+kind);
        }
        this.markLayers=['memory','real'].map(pattern=>new G.ShibuyaMarks.Layer(this,{
          pattern,seed:opt.seed??23,clock:this.clock,
          only:G.ShibuyaMarks.MARK_MIX[pattern].filter(kind=>only===null||only.includes(kind))
        }));
      }else{
        // 従来の1層は同じ順序・引数で生成し、乱数とノード接続を保つ。
        this.markLayers=this.markPattern?[new G.ShibuyaMarks.Layer(this,{pattern:this.markPattern,seed:opt.seed??23,clock:this.clock,only:opt.markOnly})]:[];
      }
      this.scaleLayer=this.isScale?new G.ShibuyaScale.Layer(this,{seed:opt.seed??23}):null;
    }
    // listenerは原点・前方-Zのまま、視線相対の方向を音源側へ適用する。
    spatialPosition(rel, distance, height = SPATIAL.sourceHeight) {
      const d=Math.max(SPATIAL.minDistance,distance);
      return {x:Math.sin(rel)*d,y:height-SPATIAL.earHeight,z:-Math.cos(rel)*d};
    }
    spatialPanner() {
      const p=this.ctx.createPanner();p.panningModel='HRTF';p.distanceModel='linear';p.rolloffFactor=0;
      return p;
    }
    position(p, position, t, tau = 0.08) {
      for(const axis of ['x','y','z'])p['position'+axis.toUpperCase()].setTargetAtTime(position[axis],t,tau);
    }
    distanceColor(distance) {
      const far=clamp(distance/SPATIAL.colorDistance);
      return {tone:1-SPATIAL.toneLoss*far,wet:1+SPATIAL.wetBoost*far};
    }
    node(n) { this.nodes.push(n); return n; }
    gain(v = 1) { const n = this.node(this.ctx.createGain()); n.gain.value = v; return n; }
    filter(type, frequency, Q = 0.7) {
      const n = this.node(this.ctx.createBiquadFilter());
      n.type = type; n.frequency.value = frequency; n.Q.value = Q; return n;
    }
    param(p, value, t, tau = 0.12) {
      const prev = this.values.get(p);
      if (!this.first && prev !== undefined && Math.abs(value - prev) < 0.0001 + Math.abs(prev) * 0.003) return;
      this.values.set(p, value);
      if (this.first) p.setValueAtTime(value, t); else p.setTargetAtTime(value, t, tau);
    }
    source(buffer, dest, loop = false, t = this.ctx.currentTime, offset = 0) {
      const s = this.ctx.createBufferSource(); s.buffer = buffer; s.loop = loop; s.connect(dest);
      this.sources.add(s); s.onended = () => { s.disconnect(); this.sources.delete(s); };
      s.start(t, offset); return s;
    }
    noise(seconds) {
      const b = this.ctx.createBuffer(1, Math.ceil(seconds * this.ctx.sampleRate), this.ctx.sampleRate);
      const d = b.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = this.random() * 2 - 1;
      // ループの継ぎ目だけ短く消す。
      const fade = Math.floor(this.ctx.sampleRate * 0.012);
      for (let i = 0; i < fade; i++) { d[i] *= i / fade; d[d.length - 1 - i] *= i / fade; }
      return b;
    }
    impulse(seconds, bright) {
      const b = this.ctx.createBuffer(2, Math.ceil(seconds * this.ctx.sampleRate), this.ctx.sampleRate);
      for (let c = 0; c < 2; c++) {
        const d = b.getChannelData(c); let low = 0;
        for (let i = 0; i < d.length; i++) {
          low += (this.random() * 2 - 1 - low) * bright;
          d[i] = low * Math.exp(-7 * i / d.length) * Math.min(1, i / (this.ctx.sampleRate * 0.01));
        }
      }
      return b;
    }
    build(out) {
      const ctx = this.ctx;
      // 左右の幅は全3層に同じようにかける。0なら中央、1なら元の左右。
      this.mix = this.gain(); this.mix.channelCount = 2; this.mix.channelCountMode = "explicit";
      const split = this.node(ctx.createChannelSplitter(2)), merge = this.node(ctx.createChannelMerger(2));
      this.mix.connect(split);
      if(this.spatial){
        const listener=ctx.listener;
        for(const [name,value] of Object.entries({positionX:0,positionY:0,positionZ:0,forwardX:0,forwardY:0,forwardZ:-1,upX:0,upY:1,upZ:0}))listener[name].value=value;
        // 戻り先はmixではなくsplit。こだまを再び送らず、幅処理だけを共有する。
        this.reflections=[-1,1].map(side=>{
          const delay=this.node(ctx.createDelay(REFLECTION.maxDelay)),tone=this.filter('lowpass',REFLECTION.cutoff),gain=this.gain(0),pan=this.node(this.spatialPanner());
          delay.delayTime.value=REFLECTION.minDelay;
          const position=this.spatialPosition(side*REFLECTION.angle,REFLECTION.distance,SPATIAL.earHeight);
          for(const axis of ['x','y','z'])pan['position'+axis.toUpperCase()].value=position[axis];
          this.mix.connect(delay);delay.connect(tone);tone.connect(gain);gain.connect(pan);pan.connect(split);
          return {delay,gain};
        });
      }
      this.width = [this.gain(1), this.gain(1), this.gain(0), this.gain(0)];
      split.connect(this.width[0], 0); split.connect(this.width[1], 1);
      split.connect(this.width[2], 0); split.connect(this.width[3], 1);
      this.width[0].connect(merge, 0, 0); this.width[1].connect(merge, 0, 1);
      this.width[2].connect(merge, 0, 1); this.width[3].connect(merge, 0, 0);
      const limit = this.node(ctx.createDynamicsCompressor());
      limit.threshold.value = -8; limit.knee.value = 6; limit.ratio.value = 8;
      limit.attack.value = 0.003; limit.release.value = 0.15;
      this.master = this.gain(0.8);
      const ceiling=this.node(ctx.createWaveShaper()),curve=new Float32Array(2049);
      for(let i=0;i<curve.length;i++){const x=i/1024-1;curve[i]=0.95*Math.tanh(x/0.95);}
      ceiling.curve=curve;this.afterWidth=this.gain(1);merge.connect(this.afterWidth);this.afterWidth.connect(limit);limit.connect(ceiling);ceiling.connect(this.master);this.master.connect(out);
      // 通常は共通音の圧縮と旋律を分離する。立体では全体をmixへ集め、こだまと幅処理を共有する。
      // layersは各層の測定口。gateは実際のオンオフ、旋律もshopsの測定口に加える。
      this.layers={};this.gates={};
      for(const k of KEYS){this.layers[k]=this.gain(1);this.gates[k]=this.gain(0);this.gates[k].connect(this.mix);this.gates[k].connect(this.layers[k]);}
      this.layers.marks=this.gain(1);this.gates.marks=this.gain(0);
      this.gates.marks.connect(this.spatial?this.mix:this.afterWidth);this.gates.marks.connect(this.layers.marks);
      this.skyAir=this.gain();this.skyView=this.gain(1);this.skyBloom=this.gain(1);this.skyGate=this.gain(1);
      this.skyAir.connect(this.skyView);this.skyView.connect(this.skyBloom);this.skyBloom.connect(this.skyGate);this.skyGate.connect(this.gates.sky);
      this.crowdLift=this.gain(1);this.crowdLift.connect(this.gates.crowd);

      // 空。短い暗い響きと長い明るい響きの割合を変える。残響も空のスイッチで消える。
      const white = this.noise(3.7); this.skyTone = this.filter("lowpass", 1800);
      const air = this.gain(); this.skyTone.connect(air);
      this.skyDry = this.gain(0); air.connect(this.skyDry); this.skyDry.connect(this.skyAir);
      this.skyWet = [this.gain(0), this.gain(0)];
      for (let k = 0; k < 2; k++) {
        const rev = this.node(ctx.createConvolver()); rev.buffer = this.impulse(k ? 2.8 : 0.24, k ? 0.6 : 0.08);
        air.connect(this.skyWet[k]); this.skyWet[k].connect(rev); rev.connect(this.skyAir);
      }
      for (const pan of [-0.85, 0.85]) {
        const p = this.node(ctx.createStereoPanner()); p.pan.value = pan;
        this.source(white, p, true, ctx.currentTime, pan < 0 ? 0 : 1.17); p.connect(this.skyTone);
      }
      this.wind=this.gain(0);this.windHP=this.filter('highpass',2000);this.windLP=this.filter('lowpass',4000);this.windLP2=this.filter('lowpass',4000);
      this.source(white,this.windHP,true,ctx.currentTime,0.7);
      this.windHP.connect(this.windLP);this.windLP.connect(this.windLP2);this.windLP2.connect(this.wind);this.wind.connect(this.skyAir);
      this.hum = this.gain(0); this.hum.connect(this.gates.sky);
      this.humOsc=[];
      for (const [hz, level] of [[65, 1], [130, 0.24]]) {
        const o = ctx.createOscillator(), g = this.gain(level); o.frequency.value = hz;
        o.connect(g); g.connect(this.hum); this.sources.add(o); this.humOsc.push(o); o.start();
      }

      // 風の一部を4つの細い共鳴へ。「押し寄せる」は後ろ2つを視線の先の調へ。
      this.resonances=[];
      const chordInput=this.gain();this.source(white,chordInput,true,ctx.currentTime,0.31);
      for(let k=0;k<4;k++){
        const filter=this.filter('bandpass',300+k*110,28),level=this.gain(0),pan=this.node(ctx.createStereoPanner());
        pan.pan.value=(k-1)*0.4;chordInput.connect(filter);filter.connect(level);level.connect(pan);pan.connect(this.skyAir);
        this.resonances.push({filter,level,pan});
      }
      // 人。共有ノイズから最大8人ぶんだけ作る。粒を大量に発生させない。
      this.crowdDry = this.gain(1); this.crowdWet = this.gain(0.2);
      const people = this.gain(), delay = this.node(ctx.createDelay(0.5)), feedback = this.gain(0.22);
      delay.delayTime.value = 0.113;
      const roomTone = this.filter("lowpass", 1800);
      people.connect(this.crowdDry); this.crowdDry.connect(this.crowdLift);
      people.connect(this.crowdWet); this.crowdWet.connect(delay); delay.connect(roomTone);
      roomTone.connect(feedback); feedback.connect(delay); roomTone.connect(this.crowdLift);
      this.voices = Array.from({length: 8}, (_, k) => {
        const first = this.filter("bandpass", 600, 3), second = this.filter("bandpass", 1400, 4);
        const syllable = this.gain(0), level = this.gain(0), tone=this.filter("lowpass",3200), p = this.node(ctx.createStereoPanner());
        p.pan.value = (k / 7 * 2 - 1) * 0.8;
        const src = this.source(white, first, true, ctx.currentTime, k * 0.41); src.connect(second);
        first.connect(syllable); second.connect(syllable); syllable.connect(level); level.connect(tone); tone.connect(p); p.connect(people);
        return {first, second, syllable, level, tone, pan:p, next: ctx.currentTime, scale: 0.8 + k * 0.06};
      });

      this.floorLevel=this.gain(0);this.floorTone=this.filter('lowpass',1400);const floorHP=this.filter('highpass',240);
      this.floorPan=this.node(ctx.createStereoPanner());this.source(white,floorHP,true,ctx.currentTime,2.2);
      floorHP.connect(this.floorTone);this.floorTone.connect(this.floorLevel);this.floorLevel.connect(this.floorPan);this.floorPan.connect(this.crowdLift);
      // 店は7素材を使い回す。全店舗数で回数を変える。1秒に3回以下。
      this.shopBus=this.gain();const shopHP=this.filter('highpass',850),shopLP=this.filter('lowpass',3900);
      this.shopBus.connect(shopHP);shopHP.connect(shopLP);shopLP.connect(this.gates.shops);
      // 旋律専用の声は1つ。1〜4kHzの店のフィルターは通さず、低い音域の基音を残す。
      this.melodyOsc=ctx.createOscillator();this.melodyOsc.type='sine';this.melodyEnv=this.gain(0);
      const melodyTone=this.filter('lowpass',3000);this.melodyTone=melodyTone;this.melodyPan=this.node(this.spatial?this.spatialPanner():ctx.createStereoPanner());
      this.melodyOsc.connect(melodyTone);melodyTone.connect(this.melodyEnv);this.melodyEnv.connect(this.melodyPan);
      this.melodyGate=this.gain(0);this.melodyWet=this.gain(0);
      const echo=this.node(ctx.createDelay(0.5)),echoTone=this.filter('lowpass',2600),melodyFeedback=this.gain(0.25);
      if(this.spatial)this.shopReverb=echo; // 店の距離用送りも既存の短い響きを使う。
      echo.delayTime.value=0.137;this.melodyPan.connect(this.melodyGate);this.melodyPan.connect(this.melodyWet);
      this.melodyWet.connect(echo);echo.connect(echoTone);echoTone.connect(melodyFeedback);melodyFeedback.connect(echo);echoTone.connect(this.melodyGate);
      // 測定口には店の音として合流。通常の出力は共通音の圧縮後、立体ではmixへ加える。
      this.melodyGate.connect(this.layers.shops);
      if(this.spatial)this.melodyGate.connect(this.mix);
      else {
        const ms=this.node(ctx.createChannelSplitter(2)),mm=this.node(ctx.createChannelMerger(2));
        this.melodyGate.connect(ms);this.melodyWidth=[this.gain(1),this.gain(1),this.gain(0),this.gain(0)];
        ms.connect(this.melodyWidth[0],0);ms.connect(this.melodyWidth[1],1);ms.connect(this.melodyWidth[2],0);ms.connect(this.melodyWidth[3],1);
        this.melodyWidth[0].connect(mm,0,0);this.melodyWidth[1].connect(mm,0,1);this.melodyWidth[2].connect(mm,0,1);this.melodyWidth[3].connect(mm,0,0);
        const melodyMaster=this.gain(0.8);mm.connect(melodyMaster);melodyMaster.connect(out);
      }
      this.sources.add(this.melodyOsc);this.melodyOsc.start();
      this.shopBuffers = {};
      for (const kind of Object.keys(SHOP_SOUNDS)) this.shopBuffers[kind] = this.makeShop(kind);
    }
    makeShop(kind) {
      const sr = this.ctx.sampleRate, b = this.ctx.createBuffer(1, Math.ceil(sr * 1.15), sr), d = b.getChannelData(0);
      const ring = (at, freq, decay, amp) => {
        for (let i = Math.floor(at * sr); i < d.length; i++) {
          const t = i / sr - at;
          d[i] += amp * Math.sin(TAU * freq * t) * Math.exp(-t / decay) * Math.min(1, t / 0.0015);
        }
      };
      const scrape = (at, duration, amp, bright) => {
        let low = 0;
        for (let i = Math.floor(at * sr); i < Math.min(d.length, (at + duration) * sr); i++) {
          const t = i / sr - at, n = this.random() * 2 - 1; low += (n - low) * bright;
          d[i] += (n - low) * amp * Math.sin(Math.PI * t / duration) ** 2 * (0.6 + 0.4 * Math.sin(TAU * 37 * t));
        }
      };
      if (kind === "food") for (const at of [0, 0.12]) { ring(at, 1650, 0.045, 0.65); ring(at, 2710, 0.03, 0.3); }
      if (kind === "night") { ring(0, 2380, 0.22, 0.7); ring(0, 3883, 0.13, 0.25); ring(0, 6210, 0.05, 0.1); }
      if (kind === "shopping") { ring(0, 1046.5, 0.14, 0.65); ring(0.24, 784, 0.18, 0.65); }
      if (kind === "service") for (const at of [0, 0.17, 0.32]) { scrape(at, 0.055, 1.1, 0.15); ring(at, 3500, 0.006, 0.25); }
      if (kind === "leisure") for (const [at, hz] of [[0, 660], [0.09, 880], [0.18, 1320]]) ring(at, hz, 0.035, 0.65);
      if (kind === "learning") for (const at of [0, 0.15, 0.32]) scrape(at, 0.13, 0.9, 0.6);
      if (kind === "other") for (const [at, hz] of [[0, 3100], [0.045, 4700], [0.09, 2600]]) { ring(at, hz, 0.035, 0.5); scrape(at, 0.02, 0.35, 0.2); }
      let peak = 0;
      for (const x of d) peak = Math.max(peak, Math.abs(x));
      for (let i = 0; i < d.length; i++) d[i] = d[i] / Math.max(peak, 0.01) * Math.min(1, (d.length - 1 - i) / (sr * 0.02));
      return b;
    }
    setLayer(key, enabled) {
      if (!KEYS.includes(key)&&key!=="marks") throw new Error("知らない音の層: " + key);
      this.mute[key] = !enabled;
    }
    startIntro(t = this.ctx.currentTime) { this.introStart = t; this.introStage = -1; }
    intro(t) {
      const elapsed = this.introStart === null ? 30 : Math.max(0, t - this.introStart);
      const stage = Math.min(3, Math.floor((elapsed + 1e-7) / 10));
      const active = KEYS.filter((_, i) => i <= stage);
      if(this.markPattern&&stage===3)active.push("marks");
      if (stage !== this.introStage) {
        this.introStage = stage;
        if (this.onIntro) this.onIntro({stage, elapsed, time: t, active,
          added: stage < 3 ? KEYS[stage] : this.markPattern?"marks":null,
          text: ["空 — 広さで風と響きが変わります", "人を追加 — 多いほどざわめきが近づきます", this.isScale?"店を音符に — 店の前を通ると、その店の音が鳴ります":"店を追加 — 業種ごとの短い音が鳴ります", (this.markPattern?"目印を追加 — 渋谷の決まった場所の音が鳴ります":"紹介が終わりました。3つの層を聞き比べられます")][stage]});
      }
      return active;
    }
    emit(event) { if(this.onEvent)this.onEvent(event); }
    focus(a,gaze) {
      // 正面±40度ははっきり、80度より外は小さくこもる。境界で急に切らない。
      return clamp((Math.cos(angle(a-gaze))-Math.cos(80*Math.PI/180))/(Math.cos(40*Math.PI/180)-Math.cos(80*Math.PI/180)));
    }
    harmony(t,f,listener) {
      const base=this.map.resolve(f.x,f.y,f.edge),scene=f.covered?'closed':'street';
      const reason=f.closed?'地下':f.svf<0.15?'覆われた所':f.svf>=0.65?'開けた空':'通り';
      const mode=reason==='地下'?'phrygian':reason==='覆われた所'?'aeolian':reason==='開けた空'?'lydian':base.mode;
      const key={...base,base,mode,notes:MODES[mode].notes,label:NOTE_NAMES[base.tonic]+' '+MODES[mode].name,
        scene,baseLabel:base.label,targetTonic:base.tonic,signature:base.id+':'+mode+':'+reason};
      const previous=this.currentKey,streetChanged=!previous||previous.id!==key.id;
      const keyChanged=!previous||previous.signature!==key.signature;
      const soundChanged=streetChanged||previous.mode!==key.mode;
      if(keyChanged){
        const fifths=previous?((key.tonic-previous.tonic)*7+144)%12:0;
        const far=previous&&!f.covered&&previous.scene!=='closed'&&Math.min(fifths,12-fifths)>1;
        // 主音は通りに固定。場所で旋法が替わっても原形の保存値は変えない。
        if(soundChanged){
          this.keyGlide=far?1:0.65;this.lastKeyTime=t;
          if(previous)this.tuneTransition={t,duration:far?3:2.2};
        }
        this.emit({time:t,kind:'key',pitch:midiHz(60+key.tonic),midi:60+key.tonic,key:key.label,baseKey:base.label,
          targetTonic:key.tonic,tonic:key.tonic,mode:key.mode,fromTonic:previous?.tonic??null,fromMode:previous?.mode??null,
          street:base.name,reason});
      }
      let advanced=false;
      if(streetChanged){
        this.progression=progressionFor(base.id);this.chordIndex=0;this.chordElapsed=0;
      }else if(listener.moving&&this.wasWalking){
        this.chordElapsed+=Math.max(0,t-this.harmonyTime);
        if(this.chordElapsed+1e-7>=this.progression.seconds){
          const steps=Math.floor((this.chordElapsed+1e-7)/this.progression.seconds);
          this.chordIndex=(this.chordIndex+steps)%this.progression.degrees.length;
          this.chordElapsed=Math.max(0,this.chordElapsed-steps*this.progression.seconds);advanced=true;
        }
      }
      this.harmonyTime=t;this.wasWalking=!!listener.moving;
      this.chordDegree=this.progression.degrees[this.chordIndex];
      this.chordMidis=[0,2,4,8].map(d=>degreeMidi(key,this.chordDegree+d));
      if(advanced&&!soundChanged){this.keyGlide=0.4;this.tuneTransition={t,duration:1.2};}
      if(soundChanged||advanced){
        // 既存のchord記録のreasonに、進み方と今の和音を残す。
        const names=this.progression.degrees.map(d=>chordName(key,d));
        this.emit({time:t,kind:'chord',pitch:null,key:key.label,
          reason:names.join('–')+'：'+names[this.chordIndex]+'（'+(this.chordIndex+1)+'/'+names.length+'）'});
      }
      this.currentKey=key;
      return key;
    }
    motifInKey(key) {
      const base=this.map.motif(key);
      return {...base,notes:base.notes.map(n=>degreeMidi(key,midiDegree(base.key,n)))};
    }
    cadence(notes,key,target,at=this.harmonyTime) {
      // 先読みの区間に和音の切り替えがある場合は、予約した発音時刻の和音を使う。
      const ahead=this.wasWalking?Math.floor((this.chordElapsed+Math.max(0,at-this.harmonyTime)+1e-7)/this.progression.seconds):0;
      const degree=this.progression.degrees[(this.chordIndex+ahead)%this.progression.degrees.length];
      const previous=notes.at(-1),peak=Math.max(...notes),tones=[0,2,4].map(d=>degreeMidi(key,degree+d)%12),choices=[];
      for(let n=60;n<=84;n++)if(tones.includes(n%12)&&n<peak&&Math.abs(n-previous)<=4)choices.push(n);
      choices.sort((a,b)=>Math.abs(a-target)-Math.abs(b-target)||Math.abs(a-previous)-Math.abs(b-previous));
      return choices[0];
    }
    space(t,f) {
      if(this.spaceCovered===null){this.spaceCovered=f.covered;this.spaceSky=f.svf;}
      else if(f.covered!==this.spaceCovered){
        const release=!f.covered;this.spaceTransition={t,duration:release?2.6:0.8,db:release?5:0,kind:release?'release':'close'};
        this.emit({time:t,kind:release?'release':'close',pitch:null,reason:release?'地下・屋内から外へ':'地下・屋内へ',gainDb:release?5:-6,duration:release?2.6:0.8});
        this.spaceCovered=f.covered;this.spaceSky=f.svf;this.tuneTransition=null;
      }else if(!f.covered&&Math.abs(f.svf-this.spaceSky)>=0.22){
        const release=f.svf>this.spaceSky;this.spaceTransition={t,duration:release?2.2:0.9,db:release?2.5:-2.5,kind:release?'release':'close'};
        this.emit({time:t,kind:release?'release':'close',pitch:null,reason:'空の広さが大きく変わった',gainDb:release?2.5:-2.5,duration:release?2.2:0.9});
        this.spaceSky=f.svf;this.tuneTransition=null;
      }
      const tr=this.spaceTransition,u=tr?clamp((t-tr.t)/tr.duration):1;
      return tr&&u<1?Math.pow(10,tr.db/20*Math.sin(Math.PI*u)):1;
    }
    updateSideKey(t,f,viewed,listener,key) {
      if(!this.pattern.side)return;
      if(!viewed.changed&&this.sideKey&&!(listener.moving&&t-this.sideAt>=4))return;
      const a=viewed.changed?viewed.target:viewed.gaze,side=this.map.resolve(f.x+Math.sin(a)*65,f.y+Math.cos(a)*65);
      const bin=((Math.round(a/TAU*12)%12)+12)%12;
      let inversion=bin%3,notes=[side.notes[inversion],side.notes[(inversion+2)%7]+12];
      let signature=side.id+':'+side.tonic+':'+notes.join(',');
      // 同じ名前の道が見えていても、向いた先に応じて和音の置き方を替える。
      if(signature===this.sideSignature){inversion=(inversion+1)%3;notes=[side.notes[inversion],side.notes[(inversion+2)%7]+12];signature=side.id+':'+side.tonic+':'+notes.join(',');}
      this.sideVersion++;this.sideKey={...side,chord:notes};this.sideSignature=signature;this.sideAt=t;
      this.emit({time:t,kind:'sideKey',pitch:null,key:side.label,street:side.name,gaze:a,
        pitches:notes.map(n=>midiHz(60+side.tonic+n)),midis:notes.map(n=>60+side.tonic+n),resonances:[2,3],audible:!f.covered,mainKey:key.label});
    }
    shopPitch(sp,key) {
      // 句の外は通りのメロディの音を順不同に拾う。店番号では高さを固定しない。
      // 店の素材の帯域に合わせて2オクターブ上げる（切れはしにも同じ移しかたを使う）。
      const motif=this.motifInKey(key),midi=motif.notes[Math.floor(this.shopR()*motif.notes.length)]+24;
      return {degree:key.notes.indexOf((midi-key.tonic+120)%12),midi};
    }
    chooseShop(f,gaze,listener,t,key) {
      const weights=f.shops.map(sp=>{
        const focus=this.focus(sp.a,gaze);
        const ahead=Math.cos(sp.a-(listener.heading||0)),recent=t-(this.usedShops.get(sp.j)??-100);
        // 句の外は、音程のつながりを選ばない。距離・視線・通り過ぎる順だけを使う。
        return (0.12+focus)*sp.o/(4+sp.d)*(listener.moving?(ahead>0?1.3:0.65):1)*
          (recent<1.5?0.04:1);
      });
      let u=this.shopR()*weights.reduce((a,b)=>a+b,0),i=0;
      for(;i<weights.length-1&&u>weights[i];i++)u-=weights[i];
      return f.shops[i];
    }
    scaleNotes(key,lo,hi,chordOnly=false) {
      const degrees=chordOnly?[0,2,4]:[0,1,2,3,4,5,6],result=[];
      for(let midi=lo;midi<=hi;midi++)if(degrees.some(d=>(midi-key.tonic+120)%12===key.notes[d]))result.push(midi);
      return result;
    }
    visibleShops(f,gaze) {return f.shops.filter(s=>s.o>0&&s.d<40&&Math.abs(angle(s.a-gaze))<=40*Math.PI/180);}
    placeChange(t,f,gaze,listener,key) {
      // 時計ではなく、実際に見えてきた店・通り・角を句のきっかけにする。
      // この観察は全パターン共通。旋律側は読むだけで、店の句の状態を消費しない。
      const visible=this.visibleShops(f,gaze),group=visible.map(s=>s.j).sort((a,b)=>a-b).join(','),old=this.placeState;
      const heading=listener.heading||0,turn=old&&listener.moving&&Math.abs(angle(heading-old.heading))>Math.PI/5;
      let reason='';
      if(old&&old.covered&&!f.covered)reason='地下から出た';
      else if(old&&old.street!==key.id)reason='通りが変わった';
      else if(turn)reason='角を曲がった';
      else if(visible.length>=5&&(!old||group!==old.group)&&(!old||Math.abs(angle(gaze-old.gaze))>0.15||old.count<5))reason='見た先に店が集まった';
      if(reason&&t-this.placeCue.time>=0.8)this.placeCue={serial:this.placeCue.serial+1,time:t,reason};
      this.placeState={street:key.id,covered:f.covered,heading:!old||turn?heading:old.heading,
        group,count:visible.length,gaze:reason?gaze:(old?.gaze??gaze)};
      return visible;
    }
    phraseTrigger(t,used,last) {
      if(this.placeCue.serial!==used&&t-this.placeCue.time<=2.5)return this.placeCue.reason;
      return t-last>=30?'30秒の例外':null;
    }
    phraseReady(t,used,last) {return !!this.phraseTrigger(t,used,last);}
    melodyMotif(key) {
      // 記録: original=原形、sequence=高さ、inversion=裏返し、ending=終わり、fragment=前半と新しい続き、rhythm=リズム。
      // 6句で一周。最初は原形、続く5句では5種類を必ず1度ずつ使う。
      // 音の形を変える句を間に挟み、原形・高さ・リズムだけが連続しない順にする。
      const mapped=this.motifInKey(key),visit=this.melodyVisitCount,cycle=Math.floor(visit/6),R=this.melodyR;
      // 旋法の置き換えで5半音の跳びが6半音になる場合も、原形に近い合法の形へ先に収める。
      const base={...mapped,notes:fitMelody(mapped.notes,key,mapped.notes.length-2)||fitMelody(mapped.notes,key,0)};
      const order=['original','inversion','sequence','ending','fragment','rhythm'];
      const variant=order[visit%6],degrees=base.notes.map(n=>midiDegree(key,n));
      let target=base.notes.slice(),gaps=base.gaps.slice(),locked=target.length-2;
      if(variant==='sequence'){
        const shifts=[-3,-2,-1,1,2,3],offset=Math.floor(R()*shifts.length);
        const candidates=shifts.slice(offset).concat(shifts.slice(0,offset)).map(d=>degrees.map(n=>degreeMidi(key,n+d)));
        // 音階の1〜3段の移しかたのうち、跳びを直さずに使えるものを優先する。
        target=candidates.find(ns=>ns.every(n=>n>=60&&n<=84)&&fitMelody(ns,key,ns.length-1))||
          candidates.find(ns=>ns.every(n=>n>=60&&n<=84))||candidates[0];
      }else if(variant==='inversion'){
        const axis=Math.min(...degrees)+Math.max(...degrees);
        target=degrees.map(d=>degreeMidi(key,axis-d));locked=0;
      }else if(variant==='ending'){
        // 最後の2音を作り替える。終止音自体は、その時の和音の中から選ぶ。
        const i=target.length-2,step=(cycle%2?1:-1)*(1+Math.floor(R()*2));
        target[i]=degreeMidi(key,degrees[i]+step);target[i+1]=degreeMidi(key,degrees[i+1]-step);
      }else if(variant==='fragment'){
        locked=Math.ceil(target.length/2);
        // 短い原形は続きを1音だけ延ばす。前半と跳びの折り返しを守っても新しい形を作れる。
        if(target.length<8){target.push(target.at(-1));gaps[gaps.length-1]=0.75;gaps.push(1.75);}
        const start=degrees[locked-1],tail=[-1,-4,-3,-2];
        for(let i=locked;i<target.length;i++)target[i]=degreeMidi(key,start+tail[(i-locked)%tail.length]);
      }else if(variant==='rhythm'){
        const i=(hash(key.id)+cycle)%(gaps.length-2);
        gaps[i]=gaps[i]>=1?0.5:1.25;gaps[i+1]=gaps[i+1]>=1?0.75:1.5;
      }
      // 裏返した形では最高音が重なることがあるので、必要な音だけを近くへ直す。
      const avoid=['inversion','fragment'].includes(variant)?contour(base.notes.slice(0,-1)):null;
      const avoidBody=variant==='ending'?base.notes.slice(0,-1).join(','):null;
      // 原形に戻る補正は避ける。終わりの変化では必要なら最後の3音まで作り替える。
      const notes=fitMelody(target,key,locked,avoid,avoidBody)||
        fitMelody(target,key,variant==='fragment'?locked:variant==='ending'?target.length-3:0,avoid,avoidBody);
      notes[notes.length-1]=this.cadence(notes.slice(0,-1),key,target.at(-1));
      this.lastMotif={shape:degrees.slice(),gaps:gaps.slice()};
      return {notes,gaps,key,shape:degrees,motifStreet:base.street,variant,repeated:variant==='original'};
    }
    choosePhraseShop(pool,R) {
      // 共通の店選びの乱数や直前の店を書き換えない。
      const weights=pool.map(s=>s.o/(4+s.d)),sum=weights.reduce((a,b)=>a+b,0);let u=R()*sum,i=0;
      for(;i<pool.length-1&&u>weights[i];i++)u-=weights[i];return pool[i];
    }
    scheduleShops(t,look,f,gaze,listener,key,enabled) {
      const rate=f.nShops>0?Math.min(3,0.1+f.nShops/40):0;
      if(!enabled||!rate||!f.shops.length){this.nextShop=Math.max(this.nextShop,t+look);this.phrase=null;return rate;}
      const visible=this.visibleShops(f,gaze).filter(s=>!['service','learning'].includes(this.city.bigNames[this.city.big[s.j]]));
      if(this.phrase&&this.phrase.currentStreet!==key.id)this.phrase=null;
      if(!this.phrase&&t>=this.nextPhrase&&visible.length&&this.phraseReady(t,this.phraseCue,this.lastPhraseAt)){
        const start=Math.ceil((Math.max(t,this.lastShopTime+1/3)-1e-7)*2)/2,total=3+Math.floor(this.phraseR()*3);
        const motifKey=this.pattern.side&&this.sideKey&&this.phraseR()<0.5?this.sideKey:key,base=this.motifInKey(motifKey);
        const wait=12+17.5*this.phraseR(),trigger=this.phraseTrigger(t,this.phraseCue,this.lastPhraseAt);
        this.phrase={id:++this.phraseSerial,total,index:0,next:start,wait,trigger,currentStreet:key.id,
          notes:base.notes.slice(0,total).map(n=>n+24),gaps:base.gaps.slice(0,total),key:motifKey,motifStreet:base.street,variant:'original'};
        // 実際に最初の音が鳴った時刻から数える。出る前に通りが変わった句は数えない。
        this.phraseCue=this.placeCue.serial;
      }
      if(this.phrase){
        const p=this.phrase;
        while(p.index<p.total&&p.next<t+look){
          const pool=visible;
          // 見る店がなくなったら少し待つ。背後の店へ勝手に旋律を移さない。
          if(!pool.length){p.next=Math.ceil((t+0.25)*4)/4;break;}
          const sp=this.choosePhraseShop(pool,this.phraseR),midi=p.notes[p.index],at=Math.max(t,p.next);
          if(p.index===0){this.lastPhraseAt=at;this.nextPhrase=at+p.wait;}
          this.shop(at,sp,gaze,p.key,{midi,phraseId:'fut-'+p.id,index:p.index,total:p.total,boostDb:4,
            motifStreet:p.motifStreet,variant:p.variant,trigger:p.trigger});
          this.phrasePitch=midi;this.lastShopTime=at;p.next=at+p.gaps[p.index];p.index++;
        }
        this.nextShop=Math.max(this.nextShop,(this.phrase?.next??t)+1/rate);
        if(this.phrase&&p.index>=p.total)this.phrase=null;
      }else{
        while(this.nextShop<t+look){
          const raw=Math.max(t,this.nextShop),beat=Math.ceil(raw*2-1e-9)/2,at=Math.max(raw+0.15*(beat-raw),this.lastShopTime+1/3);
          this.shop(at,this.chooseShop(f,gaze,listener,at,key),gaze,key);this.lastShopTime=at;this.nextShop=raw+1/rate;
        }
      }
      return rate;
    }
    scheduleMelody(t,look,f,gaze,key,enabled) {
      if(!this.pattern.melody)return;
      if(this.melodyStreet!==key.id){
        this.melodyStreet=key.id;this.melodyVisitCount=0;this.melodyPhrase=null;
        this.melodyNext=Math.max(this.melodyNext,t+0.5,this.melodyEnd+0.5);
      }
      if(!enabled||!f.shops.length){this.melodyPhrase=null;this.melodyNext=Math.max(this.melodyNext,t+0.5);return;}
      const R=this.melodyR,visible=this.visibleShops(f,gaze);
      if(!this.melodyPhrase&&t>=this.melodyNext&&visible.length&&this.phraseReady(t,this.melodyCue,this.lastMelodyAt)){
        const motif=this.melodyMotif(key),start=Math.ceil((t-1e-7)*2)/2;
        this.melodyPhrase={...motif,id:++this.melodySerial,total:motif.notes.length,index:0,next:start,played:[]};
        this.melodyCue=this.placeCue.serial;
      }
      const p=this.melodyPhrase;if(!p)return;
      while(p.index<p.total&&p.next<t+look){
        if(!visible.length){p.next=Math.ceil((t+0.25)*4)/4;break;}
        const sp=this.choosePhraseShop(visible,R),focus=this.focus(sp.a,gaze);
        const at=Math.max(t,p.next),gap=p.gaps[p.index],ending=p.index===p.total-1;
        // 句の途中で和音・場所の旋法が変わっても、終わりは発音時の和音へ着地する。
        const midi=ending?this.cadence(p.played,key,p.notes[p.index],at):p.notes[p.index];
        p.played.push(midi);
        const duration=gap-0.1,attack=0.005+R()*0.01;
        if(p.index===0){this.melodyVisitCount++;this.lastMelodyAt=at;}
        const amp=this.pattern.melody*(0.92+0.08*focus)*(0.95+0.05*sp.o),g=this.melodyEnv.gain;
        this.melodyOsc.frequency.setValueAtTime(midiHz(midi),at);
        let position;
        if(this.spatial){
          position=this.spatialPosition(sp.a-gaze,sp.d);this.position(this.melodyPan,position,at,0.05);
          this.melodyDistance=sp.d;this.melodyTone.frequency.setTargetAtTime(3000*this.distanceColor(sp.d).tone,at,0.08);
        }else this.melodyPan.pan.setTargetAtTime(Math.sin(sp.a-gaze)*0.65,at,0.05);
        g.setValueAtTime(0,at);g.linearRampToValueAtTime(amp,at+attack);g.exponentialRampToValueAtTime(amp*0.025,at+duration*0.9);g.linearRampToValueAtTime(0,at+duration);
        // 店は開始のきっかけと左右の位置。高さは通りのメロディから取る。
        this.emit({time:at,kind:'melody',shop:sp.j,pitch:midiHz(midi),midi,key:ending?key.label:p.key.label,amp,duration,attack,
          ...(this.spatial?{position,distance:sp.d}:{}),phraseId:'melody-'+p.id,noteIndex:p.index,phraseLength:p.total,grid:gap%0.5?0.25:0.5,ending,motifStreet:p.motifStreet,variant:p.variant});
        this.melodyPitch=midi;this.melodyEnd=at+duration;p.index++;p.next=at+gap;
        if(ending){this.melodyNext=Math.ceil((at+duration+2+R())*2)/2;this.melodyPhrase=null;break;}
      }
    }
    tick(now, listener, hour, look = 0.12) {
      if (this.disposed) throw new Error('終了したエンジンです');
      const t=Math.max(now,this.ctx.currentTime),h=((hour%24)+24)%24;
      const f=this.city.at(listener.x,listener.y,h,listener.heading||0,listener.edge??-1);
      f.covered=f.closed||f.svf===0;
      if(this.spatial){
        const delay=clamp(f.D/REFLECTION.speed,REFLECTION.minDelay,REFLECTION.maxDelay);
        const gains=[f.skyL,f.skyR].map(sky=>f.covered?0:REFLECTION.gain*(1-clamp(sky))*clamp(REFLECTION.near/f.D));
        this.reflections.forEach((r,i)=>{
          r.delay.delayTime.setTargetAtTime(delay,t,REFLECTION.delaySmoothing);
          r.gain.gain.setTargetAtTime(gains[i],t,REFLECTION.smoothing);
        });
        // 記録値は平滑化の目標値（秒・線形ゲイン）。
        f.echo={delayL:delay,delayR:delay,gainL:gains[0],gainR:gains[1]};
      }
      const viewed=this.gaze.tick(t,listener,f),gaze=viewed.gaze;
      if(viewed.changed)this.emit({time:t,kind:'gaze',pitch:null,gaze,target:viewed.target});
      const key=this.harmony(t,f,listener),active=this.intro(t),on={};
      let duck=1;
      if(this.markLayers.length){
        const enabled=active.includes('marks')&&!this.mute.marks;
        for(const layer of this.markLayers)layer.enabled=enabled;
        this.param(this.gates.marks.gain,enabled?1:0,t,0.04);
        for(const layer of this.markLayers)layer.tick(t,f,listener,gaze,key,this.chordMidis,look);
        duck=this.markPattern==='mix'?1:this.markLayers[0].duck;
      }
      this.placeChange(t,f,gaze,listener,key);
      for(const k of KEYS){
        on[k]=active.includes(k)&&!this.mute[k]?1:0;
        const gain=on[k]*duck;
        this.param(this.gates[k].gain,this.isScale&&k!=='shops'?gain*10**(-9/20):gain,t,0.04);
      }
      const width=0.08+0.92*clamp((f.D-2)/38);
      for(let i=0;i<4;i++){
        const value=i<2?(1+width)/2:(1-width)/2;
        this.param(this.width[i].gain,value,t,0.25);if(!this.spatial)this.param(this.melodyWidth[i].gain,value,t,0.25);
      }
      let directional=0;
      const center=Math.round(gaze/TAU*72);
      for(let k=-8;k<=8;k++){const i=((center+k)%72+72)%72;directional+=Math.cos(f.hz[i]*Math.PI/180)**2;}
      directional=f.covered?0:directional/17;
      const sky=f.covered?0:clamp(f.svf),view=0.55+0.45*directional,color=0.9+0.1*directional;
      // 中くらいに開いた道には高いノイズを戻し、差は狭い道と広場でつける。
      // 表はフィルターの上限（重心そのものではない）。間は連続して補間する。
      const bands=[[0,1600],[0.12,2100],[0.25,3700],[0.4,7900],[0.55,8000],[0.65,10300],[1,9300]];
      let band=bands.at(-1)[1];
      for(let i=1;i<bands.length;i++)if(sky<=bands[i][0]){
        const [x,a]=bands[i-1],[y,b]=bands[i];band=a+(b-a)*clamp((sky-x)/(y-x));break;
      }
      // 帯域が増えた分をならし、明るさの変更で空だけが大きくなりすぎないようにする。
      const balance=Math.min(1,Math.sqrt((1800+15000*sky**3)/band));
      const skyDry=f.covered?0:0.028+0.035*sky,wind=f.covered?0:(0.06+0.24*sky*sky)*balance;
      // 視線だけではゲインを-5.2dBまでしか下げない。4次LPの10%変化を合わせても約-8.9dB。
      // 時定数0.35秒以上で動かし、ビルを見ても空の底が途切れないようにする。
      this.param(this.skyView.gain,view,t,0.35);
      this.param(this.skyTone.frequency,(1100+3400*sky*sky)*color,t,0.4);
      this.param(this.skyDry.gain,skyDry,t,0.4);
      this.param(this.skyWet[0].gain,f.covered?0:0.05*(1-sky),t,0.4);
      this.param(this.skyWet[1].gain,f.covered?0:0.06+0.20*sky**1.3,t,0.4);
      this.param(this.windHP.frequency,1400+2400*sky*sky,t,0.4);
      const windCeiling=band*color;
      this.param(this.windLP.frequency,windCeiling,t,0.4);this.param(this.windLP2.frequency,windCeiling,t,0.4);
      this.param(this.wind.gain,wind,t,0.4);
      const bloom=this.space(t,f);this.param(this.skyBloom.gain,bloom,t,0.06);
      // 地下へは1秒以内に残響ごと閉じ、外へは2〜3秒かけてふくらむ。
      this.param(this.skyGate.gain,f.covered?0:1,t,f.covered?0.12:0.35);
      this.param(this.hum.gain,f.covered?0.0325:0,t,0.15);
      this.humOsc.forEach((o,i)=>this.param(o.frequency,midiHz(36+key.tonic)*(i+1),t,this.keyGlide));
      this.updateSideKey(t,f,viewed,listener,key);
      // 通りの和音へ4つの共鳴を移す。和音の進行は約1.2秒、調・旋法の変化は約2〜3秒。
      const tune=this.tuneTransition,u=tune?clamp((t-tune.t)/tune.duration):1,tuneGain=1+(u<1?0.28*Math.sin(Math.PI*u):0);
      const resLevels=[0.85,0.65,0.55,0.45];
      for(let i=0;i<4;i++){
        const r=this.resonances[i],side=this.pattern.side&&this.sideKey&&i>=2;
        const midi=side?60+this.sideKey.tonic+this.sideKey.chord[i-2]:this.chordMidis[i];
        this.param(r.filter.frequency,midiHz(midi),t,side?0.55:this.keyGlide);
        this.param(r.level.gain,f.covered?0:resLevels[i]*(0.8+0.2*sky)*tuneGain,t,0.35);
      }
      this.param(this.melodyGate.gain,on.shops*duck,t,0.04);
      this.param(this.melodyWet.gain,f.covered?0:this.spatial?(0.06+0.14*sky)*this.distanceColor(this.melodyDistance||0).wet:0.06+0.14*sky,t,0.4);

      // 36人なら2組、129人なら7組。50人を超えると奥のざわめきの床も増える。
      const density=clamp(f.Nnear/160),count=f.N<0.1?0:Math.min(8,Math.max(1,Math.ceil(f.Nnear/20)));
      const crowdBoost=3.2+2*clamp(f.Nnear/130);
      this.param(this.crowdLift.gain,crowdBoost,t,0.35);
      this.param(this.crowdDry.gain,0.6+0.8*density,t);
      this.param(this.crowdWet.gain,0.4*(1-density),t);
      const vowels=[[730,1090],[300,2200],[350,900],[550,1770],[460,840]],total=f.q.cum.at(-1)||0;
      let attention=0;
      for(let k=0;k<this.voices.length;k++){
        const v=this.voices[k];let j=0;
        if(total){const u=(k+0.5)/Math.max(1,count)*total;let lo=0,hi=f.q.cum.length-1;
          while(lo<hi){const mid=(lo+hi)>>1;if(f.q.cum[mid]<u)lo=mid+1;else hi=mid;}j=lo;}
        const a=total?f.q.a[j]:gaze,focus=this.focus(a,gaze);
        if(k<count)attention+=focus/Math.max(1,count);
        this.param(v.pan.pan,Math.sin(a-gaze)*0.9,t,0.1);this.param(v.tone.frequency,700+3200*focus,t,0.1);
        const level=k<count?(0.045+0.16*density)/Math.sqrt(count)*Math.min(1,f.N/8)*(0.2+0.8*focus):0;
        this.param(v.level.gain,level,t,0.1);
        while(v.next<t+look){
          const at=Math.max(t,v.next),vowel=vowels[Math.floor(this.random()*vowels.length)];
          v.first.frequency.setTargetAtTime(vowel[0]*v.scale,at,0.055);v.second.frequency.setTargetAtTime(vowel[1]*v.scale,at,0.06);
          const dur=0.15+this.random()*0.23,amp=this.random()<0.2?0.03:0.4+this.random()*0.6;
          v.syllable.gain.setTargetAtTime(amp,at,0.025);v.syllable.gain.setTargetAtTime(0.03,at+dur*0.65,0.035);v.next=at+dur;
          if(k<count&&on.crowd&&amp>0.03)this.emit({time:at,kind:'crowd',pitch:null,voice:k,amp:amp*level});
        }
      }
      const floor=0.19*clamp((f.Nnear-50)/110)**1.2*(0.3+0.7*attention);
      this.param(this.floorLevel.gain,floor,t,0.25);this.param(this.floorTone.frequency,750+1100*attention,t,0.12);
      let dirX=0,dirY=0,last=0;
      for(let j=0;j<f.q.cum.length;j++){const w=f.q.cum[j]-last;last=f.q.cum[j];dirX+=Math.sin(f.q.a[j])*w;dirY+=Math.cos(f.q.a[j])*w;}
      this.param(this.floorPan.pan,total?Math.sin(Math.atan2(dirX,dirY)-gaze)*0.45:0,t,0.15);
      // 元の店数による発音率を維持し、短い句の間だけ順序と拍を持たせる。
      let rate;
      if(this.scaleLayer){
        this.scaleLayer.enabled=!!on.shops;this.scaleLayer.tick(t,f,listener,gaze,key,this.chordMidis);
        rate=0;
      }else{
        rate=this.scheduleShops(t,look,f,gaze,listener,key,on.shops);
        this.scheduleMelody(t,look,f,gaze,key,on.shops);
      }
      this.first=false;
      this.f=Object.assign(f,{gaze,heading:listener.heading||0,key,street:this.map.resolve(f.x,f.y,f.edge).name,
        sideKey:this.sideKey?.label||null,voiceCount:count,spread:width,shopRate:rate,directionalSky:directional,
        introStage:this.introStage,levels:{sky:on.sky*(f.covered?0.0325:(skyDry+wind)*view*bloom),crowd:on.crowd*crowdBoost*((0.045+0.16*density)*(0.2+0.8*attention)+floor),shops:on.shops*rate*0.16}});
      if(this.markLayers.length){
        this.f.marks=this.markLayers.flatMap(layer=>layer.active.map(m=>({...m})));
        for(const k of KEYS)this.f.levels[k]*=duck;
        this.f.levels.marks=this.markLayers[0].enabled?Math.sqrt(this.f.marks.reduce((sum,m)=>sum+m.level*m.level,0)):0;
      }
      if(this.isScale){
        this.f.levels.sky*=10**(-9/20);this.f.levels.crowd*=10**(-9/20);
        this.f.levels.shops=on.shops*duck*Math.sqrt(this.scaleLayer.notes.history.reduce((sum,n)=>sum+n.level*n.level,0));
      }
      if(this.scaleLayer||this.markPattern==='scale')this.f.notes=[...(this.scaleLayer?.active||[]),...this.markLayers.flatMap(layer=>layer.notes?.active||[])];
      return this.f;
    }
    shop(t,sp,gaze,key,phrase=null) {
      const kind=this.city.bigNames[this.city.big[sp.j]]||'other',buffer=this.shopBuffers[kind]||this.shopBuffers.other;
      const focus=this.focus(sp.a,gaze),pitch=phrase?{midi:phrase.midi,degree:0}:this.shopPitch(sp,key),tonal=!['service','learning'].includes(kind);
      if(phrase){pitch.midi=phrase.midi;pitch.degree=key.notes.indexOf((pitch.midi-key.tonic+120)%12);}
      const nearby=focus>0.5&&sp.d<24,prominent=!!phrase||nearby;
      const gain=this.ctx.createGain(),pan=this.spatial?this.spatialPanner():this.ctx.createStereoPanner(),tone=this.ctx.createBiquadFilter();
      tone.type='lowpass';tone.frequency.value=900+2900*focus;
      const position=this.spatial?this.spatialPosition(sp.a-gaze,sp.d):null;
      if(this.spatial)tone.frequency.value*=this.distanceColor(sp.d).tone;
      // 句でも距離と視線の減衰はそのまま。同じ店の通常音から正確に4dBだけ持ち上げる。
      const amp=0.17*sp.o/(1+(sp.d/10)**1.5)*(0.14+0.86*focus)*(tonal&&!nearby?0.5:1)*(phrase?10**(phrase.boostDb/20):1);
      gain.gain.value=amp;gain.gain.setValueAtTime(amp,t);gain.gain.setValueAtTime(amp,t+1.05);
      gain.gain.linearRampToValueAtTime(0,t+1.2);
      if(this.spatial){for(const axis of ['x','y','z'])pan['position'+axis.toUpperCase()].value=position[axis];}
      else pan.pan.value=Math.sin(sp.a-gaze)*0.95;
      gain.connect(tone);tone.connect(pan);pan.connect(this.shopBus);
      let send;
      if(this.spatial){send=this.ctx.createGain();send.gain.value=SPATIAL.shopSend*this.distanceColor(sp.d).wet;pan.connect(send);send.connect(this.shopReverb);}
      const source=this.ctx.createBufferSource();source.buffer=buffer;
      const reference={food:1650,night:2380,shopping:1046.5,leisure:660,other:3100};
      if(tonal)source.playbackRate.value=midiHz(pitch.midi)/reference[kind];
      source.connect(gain);this.sources.add(source);source.start(t);source.stop(t+1.25);
      source.onended=()=>{source.disconnect();gain.disconnect();tone.disconnect();pan.disconnect();if(send)send.disconnect();this.sources.delete(source);};
      this.usedShops.set(sp.j,t);this.previousPitch=pitch.midi;
      const event={time:t,kind:phrase?'phrase':'shop',shop:sp.j,type:kind,pitch:tonal?midiHz(pitch.midi):null,midi:tonal?pitch.midi:null,
        degree:pitch.degree,key:key.label,distance:sp.d,open:sp.o,amp,...(this.spatial?{position}:{pan:pan.pan.value}),focus,prominent};
      if(phrase)Object.assign(event,{phraseId:phrase.phraseId,noteIndex:phrase.index,phraseLength:phrase.total,boostDb:phrase.boostDb,motifStreet:phrase.motifStreet,variant:phrase.variant,trigger:phrase.trigger});
      this.emit(event);if(this.onShop)this.onShop(event);
    }
    dispose() {
      if (this.disposed) return;
      this.disposed = true;
      for(const layer of this.markLayers)layer.dispose();
      this.scaleLayer?.dispose();
      for (const s of this.sources) { s.stop(); s.disconnect(); }
      this.sources.clear();
      for (const n of this.nodes) n.disconnect();
      this.nodes.length = 0; this.values.clear();
    }
  }
  G.ShibuyaSoundV3 = {Engine, SHOP_SOUNDS, PATTERNS, MODES, StreetKeys, Gaze, keysFor};
})(typeof window !== "undefined" ? window : globalThis);
