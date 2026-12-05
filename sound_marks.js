/* 渋谷の目印の音 — 録音素材なし。曲・フックはこの作品用のオリジナル。
 * 座標: x=東、y=北、渋谷駅からm。位置はおおよそ。横断歩道の実際の音種は未確認。
 * 種類       名前                 位置                                      距離  音
 * gate       改札のチャイム       (-58,92),(60,30),(-15,-45)                35m  長3度下がる2音
 * birds      階段の鳥の声         (-50,100),(75,62),(20,15)                 40m  地下・屋内だけのチュン
 * signal     横断歩道             (-95,166)から(±25,±20)                   60m  北西/南東カッコー、北東/南西ピヨ
 * screens    大きな画面           (-125,192),(-68,200),(-60,140)           180m  116/124/132BPM、A/D♭/Fの4小節×2
 * train      電車                 下のMARKS.train.linesの折れ線           300m  動く列車の区間、ゴーとガタン・ゴトン
 * expressway 首都高の継ぎ目       玉川通り・玉川通り(道玄坂上)・六本木通り  25m  低い2連の打音と車のシュー
 * skate      スケボー             (10,490)                                 90m  転がる→跳ぶ→着地
 * water      渋谷川の水           (118,-30)→(130,-80)→(148,-140)           45m  水の壁と小さな泡
 * truck      宣伝トラック         下のloopを逆向きに4m/s                  200m  明るい8小節とエンジン
 *
 * 音量表     base     h（m、実音の半分の振幅になる距離。trainだけ既存の式）
 * gate       .60      11
 * birds      .90      20
 * signal     .75      19
 * screens    .40      40
 * train      .70      10m以内最大、60mで約-12dB
 * expressway .55       9
 * skate      .85      40
 * water      .70      15
 * truck      .70      35
 * beaconはmax(realの減衰, 0.3×min(1,30/max(30,d)))。spotのトラックも接近・通過が分かるよう距離で減衰。
 * 選択は種類ごとの代表を先に確保。同種は2つまで（beaconは1つ）。
 * 再生中の候補は順位だけ+3dB（×1.41）。実際の音量・active.levelには足さない。
 *
 * パターン  名前             距離/声数                音と歩き方の仮説
 * real      そのまま         上表/最大8               近づくと聞こえ、渋谷の場所が重なる
 * memory    思い出の中       上表/最大8               今の調、-2dB、3kHz、3秒の響き。気分として混ざる
 * beacon    遠くから呼ぶ     拡大/上位3種類     近くはreal、遠くは小さな尾。方向へ歩きたくなる
 * spot      立ち止まる場所   SPOTSの内側/最大8        他の音を2秒で-10dB、目印の増幅0dB。聞くために止まる
 * mix       混ぜる           memoryとrealの2層       MARK_MIXの表で種類ごとの鳴らし方を決める（Engineで構成）
 * scale     音階             realと同じ/最大8        9種類の形を今の音階のモチーフへ。duckなし
 *
 * API: new ShibuyaMarks.Layer(engine,{pattern,seed,clock,only:null})
 * patternはreal / memory / beacon / spot / scale。mixはEngineのopt.marksに指定する。
 * scaleのみsound_scale.jsのToneBank・音名・予約管理を使う。notes.activeが音名表示用。
 * onlyは種類名1つ・種類名の配列・null（全種類）。空配列は何も鳴らさない。未知の種類名はエラー。
 * tick(t,f,listener,gaze,key,chordMidis,look) / duck / active / state(t) / dispose()
 * tはAudioContextの時刻（OfflineAudioContextでは予約する時刻）。都市の時計はt+clock。
 * 声数は「一つの目印の定位バス」の数。各バス内で短い音と連続音を共有・再利用する。
 */
(function(G){
  'use strict';
  // 音源の地面からの高さ（m）。耳はEngine側で1.6m引く。
  const MARK_HEIGHTS=Object.freeze({screens:20,expressway:10,train:6,signal:3,birds:3,gate:1.5,truck:1.5,skate:0,water:-3});
  const SPATIAL_DISTANCE=Object.freeze({range:100,toneLoss:0.25,sendBoost:0.12});
  const TAU=2*Math.PI,clamp=(x,a=0,b=1)=>Math.max(a,Math.min(b,x));
  const mod=(x,n)=>(x%n+n)%n,hz=n=>440*2**((n-69)/12);
  const rng=seed=>()=>{seed=seed+0x6D2B79F5|0;let n=Math.imul(seed^seed>>>15,1|seed);n=n+Math.imul(n^n>>>7,61|n)^n;return ((n^n>>>14)>>>0)/4294967296;};
  const MARKS={
    gate:{base:.60,h:11,name:'改札のチャイム',radius:35,points:[[-58,92],[60,30],[-15,-45]],names:['ハチ公口','東口','南口']},
    birds:{base:.90,h:20,name:'階段の鳥の声',radius:40,points:[[-50,100],[75,62],[20,15]]},
    signal:{base:.75,h:19,name:'横断歩道の音',radius:60,points:[[-120,186],[-70,146],[-70,186],[-120,146]],types:['cuckoo','cuckoo','piyo','piyo']},
    screens:{base:.40,h:40,name:'大きな画面の音楽',radius:180,points:[[-125,192],[-68,200],[-60,140]],tempos:[116,124,132],tonics:[9,1,5],switches:[16,20,24]},
    train:{base:.70,h:null,name:'電車',radius:300,lines:[
      {id:'jr_n',name:'JR北側',xy:[[0,-20],[-25,200],[-67,465],[-110,750]],reference:[-67,465],times:[40,150,255,360,463,560],length:220,speed:11},
      {id:'jr_s',name:'JR南側',xy:[[0,-20],[30,-150],[70,-350],[110,-560]],reference:[30,-150],times:[20,120,230,330,440,540],length:220,speed:11},
      {id:'ginza',name:'銀座線',xy:[[-10,30],[40,95],[160,140],[330,200]],reference:[40,95],times:[70,200,330,470],length:100,speed:9},
      {id:'inokashira',name:'井の頭線',xy:[[-90,-5],[-300,10],[-520,30]],reference:[-200,7],times:[110,350],length:100,speed:9}
    ]},
    expressway:{base:.55,h:9,name:'首都高の継ぎ目',radius:25,streets:['玉川通り','玉川通り(道玄坂上)','六本木通り']},
    skate:{base:.85,h:40,name:'MIYASHITA PARKのスケボー',radius:90,points:[[10,490]]},
    water:{base:.70,h:15,name:'渋谷川の水',radius:45,xy:[[118,-30],[130,-80],[148,-140]]},
    truck:{base:.70,h:35,name:'宣伝トラック',radius:200,speed:4,loop:[[-93,164],[-105,170],[-123,177],[-134,183],[-152,184],[-168,183],[-183,181],[-203,187],[-224,196],[-207,238],[-197,285],[-178,292],[-144,283],[-115,276],[-86,271],[-70,269],[-81,260],[-91,210],[-94,196],[-97,182],[-93,164]]}
  };
  const MARK_PATTERNS={real:{name:'そのまま',max:8},memory:{name:'思い出の中',max:8},
    beacon:{name:'遠くから呼ぶ',max:3,radii:{gate:250,birds:40,signal:350,screens:600,train:600,expressway:250,skate:250,water:150,truck:450}},
    spot:{name:'立ち止まる場所',max:8},scale:{name:'音階',max:8}};
  const MARK_MIX={memory:['gate','birds','expressway'],real:['signal','screens','train','skate','water','truck']};
  // scaleの音符だけに掛ける音量補正（dB）。「そのまま」との実測差を種類ごとに調整。
  const SCALE_GAIN_DB={gate:19,birds:10,signal:16.5,screens:5,train:4,expressway:5,skate:3.5,water:18.5,truck:-3.5};
  // トラックの創作旋律。2小節のAを軸に A A B A′。各配列は1小節、各要素は8分音符1歩。
  // 0始まりの音階の段、nullは休符。隣接音・3度以内で動き、強拍は0・2・4段、最後は主音。
  const SCALE_TRUCK=[
    [0,null,1,2,2,null,1,null], [2,null,3,2,0,null,1,null], // A
    [0,null,1,2,2,null,1,null], [2,null,3,2,0,null,1,null], // A
    [2,null,3,4,4,null,3,null], [4,null,3,2,2,null,1,null], // B
    [0,null,1,2,2,null,1,null], [2,null,1,null,0,null,0,null] // A′
  ];
  // 「地下の階段」は2つの中心を持つ1か所。合計8か所。
  const SPOTS=[
    {id:'scramble',name:'スクランブル交差点',points:[[-95,166]],radius:30,kinds:['signal','screens']},
    {id:'gate',name:'ハチ公前',points:[[-80,108]],radius:25,kinds:['gate']},
    {id:'stairs',name:'地下の階段',points:[[-50,100],[75,62]],radius:25,kinds:['birds'],indoor:true},
    {id:'underpass',name:'JRのガード下',points:[[-67,465]],radius:20,kinds:['train']},
    {id:'miyashita',name:'MIYASHITA PARK',points:[[10,490]],radius:45,kinds:['skate']},
    {id:'stream',name:'渋谷川の水',points:[[132,-85]],radius:30,kinds:['water']},
    {id:'expressway',name:'首都高の下',points:[[-79,-67]],radius:25,kinds:['expressway']},
    {id:'center',name:'センター街',points:[[-160,184]],radius:35,kinds:['truck']}
  ];
  function path(xy){const sums=[0];for(let i=1;i<xy.length;i++)sums.push(sums[i-1]+Math.hypot(xy[i][0]-xy[i-1][0],xy[i][1]-xy[i-1][1]));return {xy,sums,length:sums[sums.length-1]};}
  function point(p,s){s=clamp(s,0,p.length);let i=1;while(i<p.sums.length-1&&p.sums[i]<s)i++;const u=(s-p.sums[i-1])/(p.sums[i]-p.sums[i-1]||1);return [p.xy[i-1][0]+u*(p.xy[i][0]-p.xy[i-1][0]),p.xy[i-1][1]+u*(p.xy[i][1]-p.xy[i-1][1])];}
  function nearest(p,x,y,lo=0,hi=p.length){
    let best={distance:Infinity,point:[x,y],s:0};
    for(let i=1;i<p.xy.length;i++){
      const a=Math.max(lo,p.sums[i-1]),b=Math.min(hi,p.sums[i]);if(a>b)continue;
      const A=point(p,a),B=point(p,b),dx=B[0]-A[0],dy=B[1]-A[1];
      const u=clamp(((x-A[0])*dx+(y-A[1])*dy)/(dx*dx+dy*dy||1)),q=[A[0]+u*dx,A[1]+u*dy],d=Math.hypot(x-q[0],y-q[1]);
      if(d<best.distance)best={distance:d,point:q,s:a+u*(b-a)};
    }return best;
  }
  function section(p,lo,hi){return [point(p,lo),...p.xy.filter((_,i)=>p.sums[i]>lo&&p.sums[i]<hi),point(p,hi)];}

  // すべて初期化時に合成する。発音時はBufferSourceと再生速度だけを変える。
  class Bank {
    constructor(ctx,seed,memory){this.ctx=ctx;this.sr=ctx.sampleRate;this.R=rng(seed);this.b={};this.build(memory);}
    make(name,seconds,paint,loop=false){
      const length=Math.ceil(seconds*this.sr),overlap=loop?Math.min(Math.round(this.sr*.06),Math.floor(length/2)):0;
      // 60ms余分に合成した末尾を頭へ重ねる。曲の小節長・テンポは短くしない。
      const a=new Float32Array(length+overlap);paint(a);
      for(let i=0;i<overlap;i++){
        const u=i/Math.max(1,overlap-1),w=u*u*(3-2*u);
        // 独立したノイズ同士でも途中で音量が落ちない等電力のクロスフェード。
        a[i]=a[length+i]*Math.cos(w*Math.PI/2)+a[i]*Math.sin(w*Math.PI/2);
      }
      let peak=0;for(let i=0;i<length;i++)peak=Math.max(peak,Math.abs(a[i]));
      const b=this.ctx.createBuffer(1,length,this.sr),d=b.getChannelData(0),fade=Math.max(1,Math.round(this.sr*.004));
      for(let i=0;i<length;i++)d[i]=a[i]/Math.max(1,peak/.85)*(loop?1:Math.min(1,i/fade,(length-1-i)/fade));
      this.b[name]=b;return b;
    }
    tone(a,at,dur,f0,f1,amp,decay=0,wave='sine',flat=false){
      const sr=this.sr,start=Math.round(at*sr),n=Math.round(dur*sr);let phase=0;
      for(let j=0;j<n&&start+j<a.length;j++){
        const t=j/sr,u=j/n;phase+=TAU*(f0+(f1-f0)*u)/sr;
        const s=Math.sin(phase),v=wave==='bell'?s+.25*Math.sin(phase*2)+.1*Math.sin(phase*2.76):wave==='square'?Math.tanh(3*s):s;
        const env=flat?1:Math.min(1,t/.003,(dur-t)/.012)*(decay?Math.exp(-t/decay):Math.sin(Math.PI*u)**.4);
        a[start+j]+=amp*v*env;
      }
    }
    bandpass(a,lo,hi){
      // Butterworthの双2次HP + LP（各12dB/oct）。広い1次帯域による音色の混同を避ける。
      for(const [frequency,highpass] of [[lo,true],[hi,false]]){
        if(frequency<=0)continue;
        const w=TAU*Math.min(frequency,this.sr*.49)/this.sr,c=Math.cos(w),alpha=Math.sin(w)/Math.SQRT2,a0=1+alpha;
        const b0=(highpass?1+c:1-c)/(2*a0),b1=(highpass?-(1+c):1-c)/a0,b2=b0,a1=-2*c/a0,a2=(1-alpha)/a0;
        let x1=0,x2=0,y1=0,y2=0;
        for(let i=0;i<a.length;i++){const x=a[i],y=b0*x+b1*x1+b2*x2-a1*y1-a2*y2;a[i]=y;x2=x1;x1=x;y2=y1;y1=y;}
      }
    }
    noise(a,at,dur,lo,hi,amp,pulse=0,flat=false){
      const sr=this.sr,start=Math.round(at*sr),n=Math.min(Math.round(dur*sr),a.length-start),data=new Float32Array(n);
      for(let j=0;j<n;j++)data[j]=this.R()*2-1;
      this.bandpass(data,lo,hi);
      for(let j=0;j<n;j++)a[start+j]+=data[j]*amp*(flat?1:Math.sin(Math.PI*j/n)**.35)*(pulse?(.7+.3*Math.sin(TAU*pulse*j/sr)):1);
    }
    speaker(a,lo,hi,echo=false){
      let low=0,high=0,e1=0,e2=0;const sr=this.sr,h=1-Math.exp(-TAU*hi/sr),l=1-Math.exp(-TAU*lo/sr),r=1-Math.exp(-TAU*3000/sr);
      const d1=Math.round(.21*sr),d2=Math.round(.33*sr);
      for(let i=0;i<a.length;i++){low+=(Math.tanh(a[i]*1.8)/1.8-low)*h;high+=(low-high)*l;
        e1+=((i>=d1?a[i-d1]:0)-e1)*r;e2+=((i>=d2?a[i-d2]:0)-e2)*r;
        a[i]=low-high+(echo?.3*(e1+e2):0);}
    }
    song(name,bpm,root,variant,bars,truck=false){
      const beat=60/bpm,dur=bars*4*beat;
      // 固定の創作フック。実在の曲や誘導メロディから引用しない。
      const hooks=[[0,7,4,9,2],[4,2,9,7,0,4],[7,11,4,2,9],[9,4,7,0,2,11]];
      this.make(name,dur,a=>{
        for(let b=0;b<bars*4;b++){
          const at=b*beat,degree=[0,5,9,7][Math.floor(b/4)%4],bass=hz(36+root+degree);
          this.tone(a,at,.16,120,50,.65,.05);this.tone(a,at,.7*beat,bass,bass,.19,.16);
          if(b%2)this.noise(a,at,.09,700,7000,.65);
          if(b%2===0)for(const interval of [0,4,7])this.tone(a,at+.5*beat,.18,hz(60+root+degree+interval),hz(60+root+degree+interval),.075,.06);
        }
        const hook=hooks[variant%hooks.length];
        for(let bar=0;bar<bars;bar+=2)hook.forEach((n,i)=>{
          const at=(bar*4+.5+i*1.25)*beat,f=hz(72+root+n);
          this.tone(a,at,.55*beat,f,f,truck?.16:.12,.16,truck?'square':'bell');
        });
        if(truck)this.noise(a,0,a.length/this.sr,20,180,.4,35,true);
        this.speaker(a,truck?300:180,truck?4500:7000,!truck);
        // エンジンは拡声器の帯域の外に足す。
        if(truck)this.noise(a,0,a.length/this.sr,20,150,.18,35,true);
      },true);
    }
    build(memory){
      this.make('bell',2,a=>this.tone(a,0,2,1047,1047,.7,.5,'bell'));
      this.make('bell_hi',2,a=>this.tone(a,0,2,1319,1319,.7,.5,'bell'));
      this.make('cuckoo',.18,a=>this.tone(a,0,.18,1050,1050,.8,.13));
      this.make('cuckoo_hi',.18,a=>this.tone(a,0,.18,1250,1250,.8,.13));
      this.make('piyo',.09,a=>this.tone(a,0,.09,2300,3100,.8));
      this.make('chirp',.11,a=>{
        // 下がりから上がりまで1つの位相・1つの包絡。70ms地点では音を切らない。
        let phase=0;for(let i=0;i<a.length;i++){
          const t=i/this.sr,f=t<.07?4200-1400*t/.07:2800+800*(t-.07)/.04;
          phase+=TAU*f/this.sr;a[i]=.7*Math.sin(phase)*Math.min(1,t/.003,(.11-t)/.012);
        }
      });
      this.make('note',.11,a=>this.tone(a,0,.11,1000,1000,.7,.05));
      this.make('joint',.32,a=>{for(const t of [0,.12]){this.noise(a,t,.06,20,900,.9);this.tone(a,t,.16,180,180,.7,.04);}});
      this.make('road',.42,a=>{for(const t of [0,.07]){this.tone(a,t,.32,70,70,.8,.12);this.noise(a,t,.025,0,800,.8);}});
      this.make('whoosh',1.5,a=>this.noise(a,0,1.5,150,1800,.7));
      // memoryの車だけ1.5kHzで丸める。再正規化せず、乱数の消費も増やさない。
      if(memory)this.bandpass(this.b.whoosh.getChannelData(0),0,1500);
      this.make('train',4,a=>{const dur=a.length/this.sr;this.noise(a,0,dur,15,250,1.2,0,true);this.noise(a,0,dur,430,560,.65,0,true);},true);
      this.make('squeal',2,a=>this.tone(a,0,a.length/this.sr,2800,2804,.6,0,'sine',true),true);
      this.make('roll',4,a=>{
        this.noise(a,0,4,80,500,1.2,8+6*this.R());
        // 約40粒/秒の路面のざらつき。単発の窓と、最後のpop/landはそのまま。
        for(let t=0;t<3.99;t+=.0125+.025*this.R())this.noise(a,t,.006,0,2000,.15+.25*this.R());
        for(let t=.3+.2*this.R();t<3.95;t+=.3+.2*this.R())this.tone(a,t,.045,1200,1200,.16,.012);
      });
      this.make('pop',.16,a=>{this.noise(a,0,.014,1400,2600,.8);this.tone(a,0,.06,700,700,.7,.022);});
      this.make('land',.38,a=>{this.tone(a,0,.25,100,60,.7,.06);for(const t of [0,.055,.12,.21])this.noise(a,t,.055,70,1300,.8);});
      this.make('water',4,a=>{
        this.noise(a,0,a.length/this.sr,500,2500,1.2,0,true);
        // 3〜8Hzで目標振幅を選び直す。滑らかにつなぎ、ゆれ自体のクリックを作らない。
        let start=0,from=.65+.6*this.R();
        while(start<a.length){
          const n=Math.max(1,Math.round(this.sr/(3+5*this.R()))),to=.65+.6*this.R();
          for(let j=0;j<n&&start+j<a.length;j++){const u=j/n,w=u*u*(3-2*u);a[start+j]*=from+(to-from)*w;}
          start+=n;from=to;
        }
      },true);
      this.make('bubbles',4,a=>{for(let t=0;t<a.length/this.sr;t+=.025+this.R()*.083){const f=500+this.R()*1000;this.tone(a,t,.02+.02*this.R(),f,Math.min(1800,f+300),.12);}},true);
      if(memory){
        const scales={lydian:[0,2,4,6,7,9,11],ionian:[0,2,4,5,7,9,11],dorian:[0,2,3,5,7,9,10],aeolian:[0,2,3,5,7,8,10],phrygian:[0,1,3,5,7,8,10]};
        for(const [mode,notes] of Object.entries(scales))this.make('bubbles_'+mode,4,a=>{
          for(let t=0;t<a.length/this.sr;t+=.025+this.R()*.083){const f=hz(72+notes[Math.floor(this.R()*7)]);this.tone(a,t,.02+.02*this.R(),f,f,.14);}
        },true);
      }
      MARKS.screens.tempos.forEach((bpm,i)=>{for(let j=0;j<2;j++)this.song('screen'+i+'_'+j,bpm,MARKS.screens.tonics[i],i+j,4);});
      this.song('truck',140,2,3,8,true);
    }
  }

  class Layer {
    constructor(engine,opt={}){
      this.engine=engine;this.ctx=engine.ctx;this.pattern=opt.pattern||'real';this.config=MARK_PATTERNS[this.pattern];
      if(!this.config)throw new Error('知らない目印パターン: '+this.pattern);
      this.only=opt.only??null;
      if(this.only!==null)for(const kind of Array.isArray(this.only)?this.only:[this.only]){
        if(!Object.prototype.hasOwnProperty.call(MARKS,kind))throw new Error('知らない目印の種類: '+kind);
      }
      this.spotTruckStart=null;this.spotTruckCycle=-1;
      this.clock=Number.isFinite(opt.clock)?opt.clock:0;this.seed=(opt.seed??23)^0x4d41524b;
      this.R=rng(this.seed);
      if(this.pattern==='scale'){
        if(!G.ShibuyaScale)throw new Error('音階にはsound_scale.jsが必要です');
        this.bank=new G.ShibuyaScale.ToneBank(this.ctx,this.seed^0x425546);this.notes=new G.ShibuyaScale.NoteTracker(engine);
      }else this.bank=new Bank(this.ctx,this.seed^0x425546,this.pattern==='memory');
      this.nodes=[];this.sources=new Set();this.values=new Map();this.active=[];this.duck=1;this.enabled=true;this.spot=null;this.spotAt=0;this.duckRamp=null;this.serial=0;
      this.output=this.gain(1);this.output.connect(engine.gates.marks);
      this.reverb=this.node(this.ctx.createConvolver());
      const seconds=this.pattern==='memory'?3:1.2,b=this.ctx.createBuffer(2,Math.ceil(this.ctx.sampleRate*seconds),this.ctx.sampleRate),R=rng(this.seed^0x495250);
      for(let c=0;c<2;c++){const a=b.getChannelData(c);let low=0;for(let i=0;i<a.length;i++){low+=((R()*2-1)-low)*.16;a[i]=low*Math.exp(-6*i/a.length)*Math.min(1,i/(this.ctx.sampleRate*.012));}}
      this.reverb.buffer=b;this.reverb.connect(this.output);
      this.slots=Array.from({length:this.config.max},()=>this.slot());
      this.lines=MARKS.train.lines.map(l=>{const p=path(l.xy);return {...l,path:p,ref:nearest(p,...l.reference).s};});
      this.water=path(MARKS.water.xy);this.truckPath=path(MARKS.truck.loop);
      this.truckStart=mod(this.truckPath.sums[7]+MARKS.truck.speed*150,this.truckPath.length);
      const L=engine.city.L;this.roads=[];
      for(let e=0;e<L.a.length;e++)if(MARKS.expressway.streets.includes(L.names[L.nm[e]])){
        const a=L.a[e],b=L.b[e];this.roads.push(path([[L.nodes[2*a],L.nodes[2*a+1]],[L.nodes[2*b],L.nodes[2*b+1]]]));
      }
      this.emitters=[];
      for(const [kind,m] of Object.entries(MARKS))if(m.points)m.points.forEach((p,i)=>this.emitters.push({id:kind+'_'+i,kind,name:m.name+(m.names?'（'+m.names[i]+'）':''),point:p,index:i,type:m.types?.[i]}));
      this.memos=new Map();this.disposed=false;
    }
    node(n){this.nodes.push(n);return n;}
    gain(v){const n=this.node(this.ctx.createGain());n.gain.value=v;return n;}
    filter(type,f,Q=.7){const n=this.node(this.ctx.createBiquadFilter());n.type=type;n.frequency.value=f;n.Q.value=Q;return n;}
    slot(){
      const input=this.gain(1),level=this.gain(0),tone=this.filter('lowpass',9000),pan=this.node(this.engine.spatial?this.engine.spatialPanner():this.ctx.createStereoPanner()),send=this.gain(0),dry=this.gain(1);
      const direct=this.gain(1);input.connect(direct);direct.connect(level);level.connect(tone);tone.connect(pan);pan.connect(dry);dry.connect(this.output);pan.connect(send);send.connect(this.reverb);
      const resonances=Array.from({length:4},()=>{const filter=this.filter('bandpass',200,12),gain=this.gain(0);input.connect(filter);filter.connect(gain);gain.connect(level);return {filter,gain};});
      return {input,direct,level,tone,pan,send,dry,resonances,id:null,sources:new Set(),loops:new Map(),until:0,releasing:false,next:0};
    }
    event(t,c,what){this.engine.emit({time:t,kind:'mark',mark:c.kind,id:c.id,name:c.name,what,distance:c.distance,angle:c.angle,level:c.level,pattern:this.pattern,...(this.engine.spatial?{position:this.engine.spatialPosition(c.angle,c.distance,MARK_HEIGHTS[c.kind])}:{})});}
    play(v,name,t,rate=1,loop=false,offset=0,amp=1){
      const buffer=this.bank.b[name],s=this.ctx.createBufferSource(),g=this.ctx.createGain();
      s.buffer=buffer;s.loop=loop;s.playbackRate.value=rate;g.gain.value=amp;
      if(loop){g.gain.setValueAtTime(0,t);g.gain.linearRampToValueAtTime(amp,t+.015);}
      s.connect(g);g.connect(v.input);
      const rec={s,g,name,rate,amp,end:loop?Infinity:t+(buffer.duration-offset)/rate};v.sources.add(rec);this.sources.add(rec);
      s.onended=()=>{s.disconnect();g.disconnect();v.sources.delete(rec);this.sources.delete(rec);};
      s.start(t,mod(offset,buffer.duration));if(loop)v.loops.set(name,rec);return rec;
    }
    stopRec(rec,t){if(t>=rec.end)return;rec.s.stop(t);rec.end=t;}
    loop(v,name,t,rate,clock,amp=1){
      let rec=v.loops.get(name);if(!rec){rec=this.play(v,name,t,rate,true,mod(clock*rate,this.bank.b[name].duration),amp);}
      else if(rec.rate!==rate){rec.s.playbackRate.setTargetAtTime(rate,t,.3);rec.rate=rate;}return rec;
    }
    stopLoop(v,name,t){const rec=v.loops.get(name);if(rec){rec.g.gain.cancelScheduledValues(t);rec.g.gain.setValueAtTime(rec.amp,t);rec.g.gain.linearRampToValueAtTime(0,t+.025);this.stopRec(rec,t+.025);v.loops.delete(name);}}
    release(v,t,duration){
      if(v.releasing)return;v.releasing=true;v.until=t+duration;
      if(this.pattern==='scale'){v.scaleQueue=[];this.notes.cancel(v,t);}
      v.level.gain.cancelScheduledValues(t);v.level.gain.setValueAtTime(v.currentLevel||0,t);v.level.gain.linearRampToValueAtTime(0,v.until);
      for(const rec of v.sources)if(rec.end>t)this.stopRec(rec,v.until);
      this.event(t,v.c,'stop');
    }
    trains(time){
      const result=[],cycle=Math.floor(time/600);
      for(const l of this.lines)for(let c=cycle-1;c<=cycle+1;c++)l.times.forEach((at,i)=>{
        // 表の時刻は列車の中央が基準点を通る時刻。長さの半分ずつを前後に置く。
        const pass=c*600+at,dir=i%2?-1:1,center=l.ref+dir*l.speed*(time-pass),lo=Math.max(0,center-l.length/2),hi=Math.min(l.path.length,center+l.length/2);
        if(lo>=hi)return;
        result.push({id:l.id+'_'+c+'_'+i,kind:'train',name:l.name,line:l.id,path:l.path,lo,hi,center,speed:l.speed,pass,dir,
          points:section(l.path,lo,hi),head:point(l.path,dir>0?hi:lo),tail:point(l.path,dir>0?lo:hi)});
      });return result;
    }
    state(t){
      const time=t+this.clock;let trains=this.trains(time);
      if(this.pattern==='spot'){
        trains=[];
        if(this.spot?.id==='underpass'){
          const l=this.lines[0],elapsed=mod(t-this.spotAt,40),center=l.ref-110+l.speed*elapsed,lo=Math.max(0,center-110),hi=Math.min(l.path.length,center+110);
          trains=[{id:'spot_train_'+this.serial,kind:'train',name:l.name,line:l.id,path:l.path,lo,hi,center,speed:l.speed,pass:this.spotAt+10,dir:1,
            points:section(l.path,lo,hi),head:point(l.path,hi),tail:point(l.path,lo)}];
        }
      }
      let truck;
      if(this.pattern==='spot'){
        const elapsed=t-this.spotAt,cycle=Math.floor(elapsed/30);
        // 周回する代わりに、場所の中では30秒ごとに次の車が手前60mから来る。
        if(this.spot?.id==='center'&&this.spotTruckStart!==null&&elapsed>=0){
          const p=point(this.truckPath,mod(this.spotTruckStart-mod(elapsed,30)*MARKS.truck.speed,this.truckPath.length));
          truck={id:'spot_truck_'+this.serial+'_'+cycle,point:p,x:p[0],y:p[1]};
        }else truck=null;
      }else{
        const p=point(this.truckPath,mod(this.truckStart-time*MARKS.truck.speed,this.truckPath.length));
        truck={id:'truck',point:p,x:p[0],y:p[1]};
      }
      return {time,trains:trains.map(({path,...s})=>s),truck,spot:this.spot?{id:this.spot.id,name:this.spot.name,inside:true,since:this.spotAt}:null};
    }
    updateSpot(t,f,listener){
      let next=null,best=Infinity;
      if(this.enabled&&this.pattern==='spot')for(const s of SPOTS){
        if(s.indoor&&!(f.closed||f.svf===0))continue;
        const d=Math.min(...s.points.map(p=>Math.hypot(listener.x-p[0],listener.y-p[1])));
        if(d<=s.radius&&d<best){next=s;best=d;}
      }
      if(next?.id!==this.spot?.id){
        if(this.spot)this.engine.emit({time:t,kind:'spot',what:'exit',spot:this.spot.name});
        this.spot=next;this.spotAt=t;this.serial++;
        this.spotTruckStart=null;this.spotTruckCycle=-1;
        this.duckRamp={at:t,from:this.duck,to:next?10**(-10/20):1,duration:next?2:3};
        if(next)this.engine.emit({time:t,kind:'spot',what:'enter',spot:next.name});
        for(const v of this.slots)if(v.id&&!v.releasing)this.release(v,t,3);
      }
      if(this.spot?.id==='center'){
        const cycle=Math.floor((t-this.spotAt)/30);
        if(cycle!==this.spotTruckCycle){
          this.spotTruckCycle=cycle;this.spotTruckStart=nearest(this.truckPath,listener.x,listener.y).s+60;
        }
      }
      const r=this.duckRamp;if(r)this.duck=r.from+(r.to-r.from)*clamp((t-r.at)/r.duration);
    }
    candidates(t,f,listener,gaze){
      const state=this.state(t),list=this.emitters.map(e=>({...e}));
      for(const train of state.trains){const l=this.lines.find(l=>l.id===train.line),q=nearest(l.path,listener.x,listener.y,train.lo,train.hi);
        list.push({...train,point:q.point,lineDistance:nearest(l.path,listener.x,listener.y).distance});}
      const water=nearest(this.water,listener.x,listener.y);list.push({id:'water',kind:'water',name:MARKS.water.name,point:water.point});
      let road=null;for(const p of this.roads){const q=nearest(p,listener.x,listener.y);if(!road||q.distance<road.distance)road=q;}
      if(road)list.push({id:'expressway',kind:'expressway',name:MARKS.expressway.name,point:road.point});
      if(state.truck)list.push({id:state.truck.id,kind:'truck',name:MARKS.truck.name,point:state.truck.point});
      const memory=this.pattern==='memory',beacon=this.pattern==='beacon',spot=this.pattern==='spot',time=t+this.clock;
      const sounding=new Set(this.slots.filter(v=>v.id&&!v.releasing).map(v=>v.id));
      const eligible=list.filter(c=>{
        if(this.only!==null&&(Array.isArray(this.only)?!this.only.includes(c.kind):c.kind!==this.only))return false;
        if(c.kind==='birds'&&!(f.closed||f.svf===0))return false;
        if(spot&&(!this.spot||!this.spot.kinds.includes(c.kind)))return false;
        if(spot&&c.kind==='gate'&&c.index!==0)return false;
        if(c.kind==='signal'&&!beacon&&!spot&&mod(time,100)>=32)return false;
        c.distance=Math.hypot(listener.x-c.point[0],listener.y-c.point[1]);c.radius=this.config.radii?.[c.kind]||MARKS[c.kind].radius;
        // spotは場所の円で判定する。ハチ公前の端でも、実際の改札位置から鳴らす。
        if(!spot&&c.distance>c.radius)return false;
        c.angle=Math.atan2(Math.sin(Math.atan2(c.point[0]-listener.x,c.point[1]-listener.y)-gaze),Math.cos(Math.atan2(c.point[0]-listener.x,c.point[1]-listener.y)-gaze));
        const front=(1+Math.cos(c.angle))/2;
        const realAtt=c.kind==='train'?1/(1+(Math.max(0,c.distance-10)/29)**2):1/(1+(c.distance/MARKS[c.kind].h)**2);
        const attenuation=beacon?Math.max(realAtt,.3*Math.min(1,30/Math.max(30,c.distance))):realAtt;
        const base=MARKS[c.kind].base;
        c.level=base*(spot&&c.kind!=='truck'?1:attenuation)*10**((-3*(1-front)+(memory?-2:0))/20);
        c.cutoff=(beacon?9000-7800*clamp(c.distance/c.radius):9000/(1+3*c.distance/c.radius))*(.35+.65*front);
        if(spot)c.cutoff=9000*(.35+.65*front);
        if(memory)c.cutoff=Math.min(3000,c.cutoff);if(c.kind==='skate')c.cutoff=Math.min(2400,c.cutoff);
        c.overhead=c.kind==='train'&&(f.closed||f.svf===0)&&c.lineDistance<20;
        if(c.overhead)c.level*=1.35;
        c.score=c.level*(sounding.has(c.id)?1.41:1);
        return true;
      }).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));
      const selected=[],counts=new Map(),ids=new Set(),perKind=beacon?1:2;
      const add=c=>{selected.push(c);ids.add(c.id);counts.set(c.kind,(counts.get(c.kind)||0)+1);};
      // 先に各種類の最上位を選ぶ。代表だけで枠を超えるときは上位の種類まで。
      for(const c of eligible){if(selected.length===this.config.max)break;if(!counts.has(c.kind))add(c);}
      // 余った枠は順位順。同じ画面・信号だけで枠を使い切らせない。
      for(const c of eligible){if(selected.length===this.config.max)break;if(!ids.has(c.id)&&counts.get(c.kind)<perKind)add(c);}
      return selected;
    }
    configure(v,c,t,key,chord){
      v.c=c;v.currentLevel=c.level;
      const p=(a,value)=>{const previous=this.values.get(a);if(previous!==undefined&&Math.abs(value-previous)<.00001+Math.abs(previous)*.002)return;this.values.set(a,value);a.setTargetAtTime(value,t,.08);};
      p(v.level.gain,c.level);
      const send=this.pattern==='memory'?.85:this.pattern==='beacon'?.12+.7*clamp(c.distance/c.radius):this.pattern==='spot'?0:c.kind==='skate'?.25:.07;
      if(this.engine.spatial){
        c.position=this.engine.spatialPosition(c.angle,c.distance,MARK_HEIGHTS[c.kind]);
        this.engine.position(v.pan,c.position,t);
        const far=clamp(c.distance/SPATIAL_DISTANCE.range);
        p(v.tone.frequency,c.cutoff*(1-SPATIAL_DISTANCE.toneLoss*far));p(v.send.gain,send+SPATIAL_DISTANCE.sendBoost*far);
      }else{
        p(v.pan.pan,c.overhead?Math.sin(c.angle)*.25:Math.sin(c.angle));p(v.tone.frequency,c.cutoff);p(v.send.gain,send);
      }
      p(v.dry.gain,this.pattern==='memory'?.8:1);
      p(v.direct.gain,this.pattern==='memory'&&['train','skate'].includes(c.kind)?.5:1);
      v.resonances.forEach((r,i)=>{
        const resonant=this.pattern==='memory'&&['train','skate'].includes(c.kind),low=c.overhead&&i===0&&this.pattern!=='scale';
        const midi=c.kind==='train'?36+key.tonic+(i%2?7:0):(chord[i%chord.length]||60);
        p(r.filter.frequency,low?100:hz(midi));p(r.gain.gain,resonant?.75:low?.8:0);
      });
    }
    queueScale(v,at,tone,degree,base=60,amp=.28,duration=1.6,extra={}){
      v.scaleQueue.push({at,tone,degree,base,amp:amp*10**(SCALE_GAIN_DB[v.c.kind]/20),duration,...extra});
    }
    scalePitch(note,key,chord){
      const S=G.ShibuyaScale;
      if(note.chordIndex===undefined)return S.degreeMidi(key,note.degree,note.base);
      const notes=S.chordNotes(key,chord),turn=mod(note.inversion||0,notes.length);
      const inverted=notes.slice(turn).concat(notes.slice(0,turn).map(m=>m+12));
      return inverted[mod(note.chordIndex,inverted.length)]+(note.octave||0)*12;
    }
    flushScale(v,t,key,chord){
      const S=G.ShibuyaScale,pending=[];
      for(const note of v.scaleQueue){
        if(note.at>t+S.LOOK+1e-7){pending.push(note);continue;}
        const at=Math.max(t,note.at),midi=this.scalePitch(note,key,chord),rate=2**((midi-this.bank.reference[note.tone])/12);
        const rec=this.play(v,note.tone,at,rate,false,0,note.amp);
        const event={time:at,kind:'note',source:'mark',mark:v.c.kind,midi,name:S.name(midi),x:v.c.point[0],y:v.c.point[1]};
        const update=(k,c)=>{const pitch=this.scalePitch(note,k,c);S.tune(rec,this.bank,note.tone,pitch,at,note.amp,note.duration);
          event.midi=pitch;event.name=S.name(pitch);event.x=v.c.point[0];event.y=v.c.point[1];};
        update(key,chord);
        this.notes.add(event,update,when=>{rec.g.gain.cancelScheduledValues(when);rec.g.gain.setValueAtTime(0,when);this.stopRec(rec,when);},v);
      }
      v.scaleQueue=pending;
    }
    scalePhrase(v,t){
      const c=v.c,R=v.R,put=(at,tone,degree,base,amp,duration,extra)=>this.queueScale(v,at,tone,degree,base,amp,duration,extra);
      if(c.kind==='gate'){
        put(t,'bell',4,72);put(t+.55,'bell',2,72);v.next=t+2.6;
      }else if(c.kind==='birds'){
        [0,1,0].forEach((d,i)=>put(t+i*.09,'bell',d,84,.24,.085));v.next=t+1.6+R()*1.4;
      }else if(c.kind==='signal'){
        if(c.type==='cuckoo'){put(t,'bell',4,72);put(t+.5,'bell',2,72);v.next=t+1.4;}
        else{for(const at of [t,t+.29]){put(at,'mallet',7,72,.25,.09);put(at+.09,'mallet',8,72,.25,.12);}v.next=t+1;}
      }else if(c.kind==='expressway'){
        put(t,'bass',0,36,.4,.35);put(t+.14,'bass',4,36,.4,.35);
        R();v.next=t+.6+R()*1.9; // 車のシューの抽選分も残し、実音と同じ不規則な間隔にする。
      }else if(c.kind==='skate'){
        const dur=1.5+R()*2.5;
        for(let offset=0;offset<dur;offset+=.125)put(t+offset,'mallet',0,48,.12,.12);
        put(t+dur,'mallet',0,72,.4,.5);v.next=t+Math.max(dur+.65,3+R()*4);
      }else if(c.kind==='water'){
        for(let i=0;i<4;i++)put(t+i*.18,'bell',0,60,.16,1.2,{chordIndex:3-i,octave:1});
        v.next=t+1.5;
      }else return;
      this.event(t,c,'phrase');
    }
    scaleContinuous(v,t){
      const c=v.c,S=G.ShibuyaScale,time=t+this.clock;
      if(c.kind==='train'){
        // 接近・離脱は実際の距離の増減。音階の0〜7段（1オクターブ）に収める。
        if(v.trainDistance!==undefined&&Math.abs(c.distance-v.trainDistance)>.001)v.trainDirection=c.distance<v.trainDistance?1:-1;
        v.trainDistance=c.distance;
        const phase=Math.floor((time-c.pass)*c.speed/20);
        if(v.axle!==phase){
          if(v.axle!==undefined)v.trainDegree=clamp(v.trainDegree+v.trainDirection,0,7);
          const second=clamp(v.trainDegree+(v.trainDirection||1),0,7);
          for(const [offset,degree] of [[0,v.trainDegree],[.14,second]]){
            this.queueScale(v,t+offset,'bass',degree,36,.35,.45);
            if(c.overhead)this.queueScale(v,t+offset,'bass',degree,24,.18,.45);
          }
          v.axle=phase;this.event(t,c,'phrase');
        }
      }else if(c.kind==='screens'||c.kind==='truck'){
        if(c.kind==='screens'){
          const cycle=Math.floor(time/MARKS.screens.switches[c.index]);
          if(v.songCycle!==undefined&&v.songCycle!==cycle)this.event(t,c,'switch');v.songCycle=cycle;
        }
        const first=Math.ceil((t-1e-7)/S.STEP);
        v.scaleStep=Math.max(v.scaleStep??first,first);
        while(v.scaleStep*S.STEP<=t+S.LOOK+1e-7){
          const step=v.scaleStep++,at=step*S.STEP;
          if(c.kind==='screens'){
            const period=MARKS.screens.switches[c.index];if(mod(at+this.clock,period)>=period-1)continue;
            const hit=c.index===0?mod(step,8)===0:c.index===1?mod(step,4)===1:[3,6].includes(mod(step,8));
            if(hit){for(let i=0;i<4;i++)this.queueScale(v,at,'ep',0,60,.12,1.2,{chordIndex:i,inversion:c.index});this.event(at,c,'phrase');}
          }else{
            const songStep=mod(Math.floor((at+this.clock+1e-7)/S.STEP),64),degree=SCALE_TRUCK[Math.floor(songStep/8)][songStep%8];
            if(degree!==null){this.queueScale(v,at,'ep',degree,60,.3,.8);this.event(at,c,'phrase');}
          }
        }
      }
    }
    phrase(v,t,key,chord){
      const c=v.c,memory=this.pattern==='memory',time=t+this.clock,R=v.R;
      const scale=d=>hz(84+key.tonic+key.notes[mod(d,7)]),emit=what=>this.event(t,c,what);
      if(c.kind==='gate'){
        const upper=chord.slice().sort((a,b)=>b-a).slice(0,2);while(upper.length<2)upper.push(72);
        this.play(v,memory?'bell':'bell_hi',t,memory?hz(upper[0]+12)/1047:1);
        this.play(v,'bell',t+.55,memory?hz(upper[1]+12)/1047:1);v.next=t+2.6;emit('phrase');
      }else if(c.kind==='birds'){
        const n=2+Math.floor(R()*3);for(let i=0;i<n;i++)this.play(v,memory?'note':'chirp',t+i*.11,memory?scale(Math.floor(R()*7))/1000:1);
        v.next=t+1.6+R()*1.4;emit('phrase');
      }else if(c.kind==='signal'){
        if(c.type==='cuckoo'){
          this.play(v,memory?'cuckoo':'cuckoo_hi',t,memory?scale(4)/1050:1);this.play(v,'cuckoo',t+.30,memory?scale(2)/1050:1);v.next=t+1.4;
        }else{
          for(const at of [t,t+.29]){
            const rec=this.play(v,'piyo',at,memory?scale(2)/2300:1);
            // 元の上昇幅を相殺し、音階の3度→5度へ滑らせる。
            if(memory){rec.s.playbackRate.setValueAtTime(rec.rate,at);rec.s.playbackRate.linearRampToValueAtTime(scale(4)/3100,at+.09/rec.rate);}
          }v.next=t+1;
        }emit('phrase');
      }else if(c.kind==='expressway'){
        this.play(v,'road',t,memory?hz(24+key.tonic)/70:1);if(R()<.3)this.play(v,'whoosh',t+.15,1,false,0,memory?10**(-6/20):1);v.next=t+.6+R()*1.9;emit('phrase');
      }else if(c.kind==='skate'){
        const dur=1.5+R()*2.5,rec=this.play(v,'roll',t);this.stopRec(rec,t+dur);
        this.play(v,'pop',t+dur);this.play(v,'land',t+dur+.23);v.next=t+Math.max(dur+.65,3+R()*4);emit('phrase');
      }
    }
    continuous(v,t,key){
      const c=v.c,time=t+this.clock,memory=this.pattern==='memory';
      // 負の半音差（同じ主音なら1オクターブ下）にして、今の調へ移すと同時に遅くする。
      const songRate=root=>memory?2**((mod(key.tonic-root,12)-12)/12):1;
      if(c.kind==='screens'){
        const period=MARKS.screens.switches[c.index],cycle=Math.floor(time/period),phase=mod(time,period),variant=mod(cycle,2),name='screen'+c.index+'_'+variant;
        if(v.songCycle!==cycle){for(const old of [...v.loops.keys()])this.stopLoop(v,old,t);if(v.songCycle!==undefined)this.event(t,c,'switch');v.songCycle=cycle;}
        if(this.pattern==='beacon'||phase<period-1)this.loop(v,name,t,songRate(MARKS.screens.tonics[c.index]),phase);else this.stopLoop(v,name,t);
      }else if(c.kind==='truck')this.loop(v,'truck',t,songRate(2),time);
      else if(c.kind==='water'){
        this.loop(v,'water',t,1,time);
        const name=memory?'bubbles_'+(key.mode||'ionian'):'bubbles';
        for(const old of [...v.loops.keys()])if(old.startsWith('bubbles')&&old!==name)this.stopLoop(v,old,t);
        this.loop(v,name,t,memory?2**(key.tonic/12):1,time,10**(6/20)); // 泡だけ+6dB。バッファの正規化で相殺しない。
      }else if(c.kind==='train'){
        this.loop(v,'train',t,1,time);
        if(Math.hypot(c.point[0],c.point[1])<150)this.loop(v,'squeal',t,1,time,.045);else this.stopLoop(v,'squeal',t);
        // 20mの車両ピッチ。通過時刻・速度に固定し、tick頻度に依存しない。
        const phase=Math.floor((time-c.pass)*c.speed/20);
        if(v.axle!==phase){this.play(v,'joint',t);v.axle=phase;this.event(t,c,'phrase');}
      }
    }
    tick(t,f,listener,gaze,key,chordMidis,look=.12){
      if(this.disposed)return;this.updateSpot(t,f,listener);
      const candidates=this.enabled?this.candidates(t,f,listener,gaze):[],wanted=new Set(candidates.map(c=>c.id));
      for(const v of this.slots){
        // OfflineAudioContextではonendedは書き出し時に来る。管理上の寿命は予約時刻で判定する。
        for(const rec of v.sources)if(rec.end<=t)v.sources.delete(rec);
        if(v.id&&v.releasing&&t>=v.until){v.id=null;v.loops.clear();v.sources.clear();}
        if(v.id&&!v.releasing&&!wanted.has(v.id))this.release(v,t,this.pattern==='spot'?3:.15);
      }
      const active=[];
      for(const c of candidates){
        let v=this.slots.find(v=>v.id===c.id&&!v.releasing);
        if(!v){
          // 消え際の声も同種の上限に含め、交代中だけ3つになるのを防ぐ。
          if(this.slots.filter(v=>v.id&&v.c.kind===c.kind).length>=(this.pattern==='beacon'?1:2))continue;
          v=this.slots.find(v=>v.id===null);if(!v)continue;
          v.id=c.id;v.releasing=false;v.songCycle=undefined;v.axle=undefined;v.c=c;v.next=t;v.R=this.memos.get(c.id)||rng(this.seed^Array.from(c.id).reduce((a,s)=>Math.imul(a^s.charCodeAt(0),16777619),2166136261));this.memos.set(c.id,v.R);
          if(this.pattern==='scale'){v.scaleQueue=[];v.scaleStep=null;v.trainDistance=undefined;v.trainDirection=0;v.trainDegree=3;}
          this.values.delete(v.level.gain);v.level.gain.cancelScheduledValues(t);v.level.gain.setValueAtTime(0,t);this.event(t,c,c.kind==='train'||c.kind==='truck'?'pass':'start');
        }
        this.configure(v,c,t,key,chordMidis);
        if(this.pattern==='scale'){
          this.scaleContinuous(v,t);
          if(t+1e-7>=v.next)this.scalePhrase(v,t);
          this.flushScale(v,t,key,chordMidis);
        }else{
          this.continuous(v,t,key);
          if(t+1e-7>=v.next)this.phrase(v,t,key,chordMidis);
        }
        active.push({id:c.id,kind:c.kind,name:c.name,distance:c.distance,level:c.level,...(this.engine.spatial?{position:c.position}:{})});
      }
      // フェード中も「実際に動いている声」の上限に含める。
      for(const v of this.slots)if(v.id&&v.releasing&&t<v.until)active.push({id:v.id,kind:v.c.kind,name:v.c.name,distance:v.c.distance,level:(v.currentLevel||0)*clamp((v.until-t)/(this.pattern==='spot'?3:.15))});
      this.active=active.sort((a,b)=>b.level-a.level);
      if(this.pattern==='scale')this.notes.tick(t,key,chordMidis);
    }
    dispose(){
      if(this.disposed)return;this.disposed=true;
      for(const rec of this.sources){try{rec.s.stop();}catch{}rec.s.disconnect();rec.g.disconnect();}this.sources.clear();
      for(const node of this.nodes)node.disconnect();this.nodes.length=0;this.values.clear();this.active=[];
      if(this.pattern==='scale')this.notes.clear();
    }
  }
  G.ShibuyaMarks={MARK_HEIGHTS,MARKS,MARK_PATTERNS,MARK_MIX,SCALE_GAIN_DB,SCALE_TRUCK,SPOTS,Layer};
})(typeof window!=='undefined'?window:globalThis);
