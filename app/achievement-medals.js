/* Original procedural insignia: vector geometry, no images or third-party assets. */
(()=>{'use strict';
const icons={
 reading:'<path d="M-23 12h46l-8-29h-30zM-18 17h36M0-17v-12M0 17v15m-15 0h30"/><path d="M-7-33q7-15 14 0" opacity=".65"/>',
 sections:'<path d="M0-25v47M-28-20q14-6 28 4 14-10 28-4v38q-14-6-28 4-14-10-28-4zM-20-10l12 3m-12 7 12 3m16-10 12-3M8 3l12-3"/><path d="M-28 26q14-5 28 4 14-9 28-4"/>',
 days:'<circle r="15"/><path d="M0-34v9m0 50v9M-34 0h9m50 0h9M-24-24l7 7m34 34 7 7M-24 24l7-7m34-34 7-7M0-8V1l7 5"/>',
 notes:'<path d="M-15 19Q-5-23 27-29Q31 2-15 19l-13 16M-15 19 17-17M-2 6l0-13M9-5h13"/><path d="M-24 30h36M-21 35H2" opacity=".55"/>',
 submitted:'<path d="m-14-31 42 42-16 16-42-42zM-20-6l-9 29 7 7 29-9M-24 25l12-12M-17-20l38 38"/><circle cx="-6" cy="7" r="5"/>',
 correct:'<path d="M0-33 29-22v23q-3 21-29 35Q-26 22-29 1v-23z"/><path d="m-14 0 10 11 20-23" stroke-width="4"/><path d="M0-23 20-15" opacity=".5"/>'
};
const rarities=[
 {level:1,name:'普通',caption:'COMMON',light:'#dce3e9',dark:'#6a7887',accent:'#edf2f6'},
 {level:5,name:'精良',caption:'UNCOMMON',light:'#a3ebbd',dark:'#387955',accent:'#c6f7d6'},
 {level:10,name:'稀有',caption:'RARE',light:'#99d2ff',dark:'#376da8',accent:'#c5e8ff'},
 {level:15,name:'史诗',caption:'EPIC',light:'#d8b3ff',dark:'#8050ab',accent:'#ebd4ff'},
 {level:20,name:'传说',caption:'LEGENDARY',light:'#ffe58a',dark:'#a98200',accent:'#fff5c4'},
 {level:25,name:'神话',caption:'MYTHIC',light:'#ffacaa',dark:'#a82e48',accent:'#ffe2b0'},
 {level:30,name:'炫彩',caption:'PRISMATIC',light:'#ffe39a',dark:'#2d3f96',accent:'#fff6dc',prismatic:true}
];
const radiant=['#fff3c8','#e8b23f','#fffbe8','#d4952b','#ffeaa6'];
const normalize=value=>Number.isFinite(Number(value))?Math.max(0,Math.floor(Number(value))):0;
function blend(a,b,t){return '#'+[1,3,5].map(i=>Math.round(parseInt(a.slice(i,i+2),16)*(1-t)+parseInt(b.slice(i,i+2),16)*t).toString(16).padStart(2,'0')).join('');}
function appearance(level){
 const rank=Math.min(rarities.length-1,Math.floor(Math.max(0,level)/5));
 const current=rarities[rank],next=rarities[Math.min(rank+1,rarities.length-1)];
 const t=Math.min(1,Math.max(0,(level-current.level)/Math.max(1,next.level-current.level)));
 return {rank,light:blend(current.light,next.light,t),dark:blend(current.dark,next.dark,t),accent:blend(current.accent,next.accent,t)};
}
const crystalMotion='<style>'+
 '.medal-svg .ba-crystal-spark{transform-box:fill-box;transform-origin:center;animation:ba-crystal-sparkle 5.2s ease-in-out infinite;animation-delay:var(--spark-delay,0s)}'+
 '.medal-svg .ba-crystal-sweep{opacity:0;animation:ba-crystal-light 7s ease-in-out infinite}'+
 '.medal-svg .ba-crystal-rays{transform-box:view-box;transform-origin:120px 120px;animation:ba-crystal-turn 60s linear infinite}'+
 '.medal-svg .ba-crystal-halo{transform-box:fill-box;transform-origin:center;animation:ba-crystal-pulse 4.5s ease-in-out infinite}'+
 '@keyframes ba-crystal-sparkle{0%,32%,100%{opacity:0;transform:scale(.4) rotate(0deg)}10%{opacity:1;transform:scale(1.2) rotate(45deg)}20%{opacity:.35;transform:scale(.8) rotate(70deg)}}'+
 '@keyframes ba-crystal-light{0%,6%{opacity:0;transform:translateX(-155px)}14%{opacity:1}30%{opacity:0;transform:translateX(230px)}100%{opacity:0;transform:translateX(230px)}}'+
 '@keyframes ba-crystal-turn{to{transform:rotate(360deg)}}'+
 '@keyframes ba-crystal-pulse{0%,100%{opacity:.55;transform:scale(.96)}50%{opacity:.9;transform:scale(1.04)}}'+
 '@media(prefers-reduced-motion:reduce){.medal-svg .ba-crystal-spark,.medal-svg .ba-crystal-rays,.medal-svg .ba-crystal-halo{animation:none!important}.medal-svg .ba-crystal-spark{opacity:.8;transform:none}.medal-svg .ba-crystal-sweep{animation:none!important;opacity:0}}'+
 '</style>';
// Top tier follows the game "apex rank" idiom: polished gold bezel, deep sapphire core, glowing emblem
// and radiant light. Lv.25 → Lv.30 blends every layer in by `amount`, so the mythic medal turns gradually.
function crystalDefs(uid,amount,light,dark){
 const stops=(items,base)=>items.map(([offset,color])=>'<stop offset="'+offset+'" stop-color="'+blend(base,color,amount)+'"/>').join('');
 return crystalMotion+
 // White gold for leaves, crown and the level plate.
 '<linearGradient id="'+uid+'glass" x1="0" y1="0" x2=".8" y2="1">'+stops([[0,'#fffdf4'],[.3,'#f6e3ad'],[.5,'#ffffff'],[.72,'#ecd08b'],[1,'#fff4d4']],dark)+'</linearGradient>'+
 // Polished yellow gold.
 '<linearGradient id="'+uid+'edge" x1="0" y1="0" x2="1" y2="1">'+stops([[0,'#a8731c'],[.2,'#fff0bb'],[.4,'#e8b23f'],[.55,'#fffbe8'],[.75,'#d4952b'],[.9,'#ffeaa6'],[1,'#8f5f15']],light)+'</linearGradient>'+
 // Radiance: warm white light for the gems and glow.
 '<linearGradient id="'+uid+'fire" x1="0" y1="0" x2="1" y2="1">'+stops([[0,'#fff6d2'],[.3,'#ffd35c'],[.5,'#ffffff'],[.72,'#f4b43a'],[1,'#fff0c0']],light)+'</linearGradient>'+
 '<linearGradient id="'+uid+'ribbon" x1="0" y1="0" x2="1" y2="1">'+stops([[0,'#1d2a66'],[.45,'#2d3f96'],[.7,'#16205a'],[1,'#0e1540']],dark)+'</linearGradient>'+
 '<radialGradient id="'+uid+'abyss" cx=".42" cy=".36" r=".72"><stop stop-color="#2e4ab0"/><stop offset=".5" stop-color="#14215e"/><stop offset="1" stop-color="#070b26"/></radialGradient>'+
 '<radialGradient id="'+uid+'table" cx=".5" cy=".46" r=".6"><stop stop-color="#ffe7a3" stop-opacity=".55"/><stop offset=".45" stop-color="#6d8cff" stop-opacity=".22"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>'+
 '<radialGradient id="'+uid+'beam"><stop offset=".3" stop-color="#fff3c4" stop-opacity=".95"/><stop offset=".75" stop-color="#ffd463" stop-opacity=".35"/><stop offset="1" stop-color="#ffd463" stop-opacity="0"/></radialGradient>'+
 '<radialGradient id="'+uid+'glow"><stop offset=".55" stop-color="#ffd76a" stop-opacity=".9"/><stop offset="1" stop-color="#ffd76a" stop-opacity="0"/></radialGradient>'+
 '<linearGradient id="'+uid+'flash"><stop stop-color="#fff" stop-opacity="0"/><stop offset=".42" stop-color="#fff" stop-opacity=".12"/><stop offset=".5" stop-color="#fff" stop-opacity="1"/><stop offset=".58" stop-color="#fff2c9" stop-opacity=".2"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>'+
 '<filter id="'+uid+'blur" x="-.4" y="-.4" width="1.8" height="1.8"><feGaussianBlur stdDeviation="2.4"/></filter>'+
 '<clipPath id="'+uid+'crystalClip"><circle cx="120" cy="120" r="86"/></clipPath>';}
function crystalHalo(uid,amount){
 // Long and short light beams behind the badge, slowly turning, over a warm glow.
 let beams='';
 for(let i=0;i<16;i++){const long=i%2===0,w=long?7:4,r=long?119:106;beams+='<path transform="rotate('+(i*22.5)+' 120 120)" d="M'+(120-w)+' 120L120 '+(120-r)+'L'+(120+w)+' 120Z"/>';}
 return '<g opacity="'+amount+'" pointer-events="none"><circle class="ba-crystal-halo" cx="120" cy="120" r="104" fill="url(#'+uid+'glow)"/>'+
 '<g class="ba-crystal-rays" fill="url(#'+uid+'beam)">'+beams+'</g></g>';
}
function crystalBody(uid,amount){
 const point=(r,a)=>{a=(a-90)*Math.PI/180;return (120+Math.cos(a)*r).toFixed(2)+','+(120+Math.sin(a)*r).toFixed(2);};
 const face=(points,fill,opacity=1,edge=.3)=>'<polygon points="'+points.join(' ')+'" fill="'+fill+'" fill-opacity="'+opacity+'" stroke="#fff6dc" stroke-opacity="'+edge+'" stroke-width=".45"/>';
 const gold=['#fff3c8','#f2c75a','#c48a25','#8a5a12'];
 let bezel='',crown='',rays='';
 // Faceted gold bezel; light comes from the upper left, so faces brighten toward that side.
 for(let i=0;i<24;i++){
  const a=i*15,b=a+15,mid=point(78,a+7.5),outerA=point(86,a),outerB=point(86,b),innerA=point(69,a),innerB=point(69,b);
  const lit=(Math.cos((a+7.5+45)*Math.PI/180)+1)/2,k=lit>.66?0:lit>.33?1:2;
  bezel+=face([outerA,outerB,mid],gold[k])+face([innerA,innerB,mid],gold[k+1])+face([outerA,innerA,mid],gold[Math.max(0,k-(i%2))])+face([outerB,innerB,mid],gold[Math.min(3,k+(i%2))]);
  if(i%6===5)bezel+=face([outerA,point(85,a+6),mid],'#ffffff',.95,.7);
 }
 // Sapphire pavilion facets around the emblem.
 const table=[],blues=['#3a5fd0','#1b2c78','#2a47a8','#101a52'];
 for(let i=0;i<8;i++){
  const a=i*45+22.5,b=a+45,c=a+22.5;table.push(point(52,a));
  crown+=face([point(69,a),point(69,c),point(52,a)],blues[i%4],.75,.22)+face([point(69,c),point(69,b),point(52,b),point(52,a)],blues[(i+1)%4],.7,.22);
  if(i===6||i===7)crown+=face([point(69,a),point(69,c),point(52,a)],'#cfe0ff',.3,.4);
 }
 for(let i=0;i<16;i++)rays+='<path transform="rotate('+(i*22.5)+' 120 120)" d="M120 '+(i%2?80:74)+'V'+(i%2?94:88)+'"/>';
 return '<g class="ba-crystal-body" opacity="'+amount+'" pointer-events="none">'+
 '<circle cx="120" cy="120" r="87" fill="url(#'+uid+'abyss)"/>'+bezel+crown+
 '<polygon points="'+table.join(' ')+'" fill="url(#'+uid+'table)" stroke="#fff3c4" stroke-opacity=".35" stroke-width=".7"/>'+
 '<g stroke="#ffe7a3" stroke-width=".9" stroke-linecap="round" opacity=".4">'+rays+'</g>'+
 '<circle cx="120" cy="120" r="69" fill="none" stroke="url(#'+uid+'edge)" stroke-width="1.6"/>'+
 '<circle cx="120" cy="120" r="87" fill="none" stroke="url(#'+uid+'edge)" stroke-width="4"/>'+
 '<circle cx="120" cy="120" r="84.6" fill="none" stroke="#fff" stroke-opacity=".55" stroke-width=".6"/>'+
 '<path d="M52 92A72 72 0 0 1 140 50" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" opacity=".8"/>'+
 '<g clip-path="url(#'+uid+'crystalClip)"><g class="ba-crystal-sweep"><path d="M-30 18H6L108 218H72Z" fill="url(#'+uid+'flash)"/></g></g></g>';
}
function crystalIconGlow(uid,amount,icon){
 return '<g transform="translate(120 115)" fill="none" stroke="#ffcf52" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" filter="url(#'+uid+'blur)" opacity="'+(.85*amount)+'">'+icon+'</g>';
}
function crystalSparkles(amount){
 const positions=[[64,58,1.15,-.6],[186,84,.8,-2.9],[173,178,.95,-1.7],[42,126,.6,-3.8],[120,12,.75,-1.1],[150,46,.5,-4.4],[86,186,.55,-2.3]];
 return '<g class="ba-crystal-sparkles" opacity="'+amount+'" pointer-events="none">'+positions.map(([x,y,s,delay])=>'<g transform="translate('+x+' '+y+') scale('+s+')"><g class="ba-crystal-spark" style="--spark-delay:'+delay+'s"><circle r="7" fill="#ffe08a" opacity=".35"/><path d="M-16 0 0-2 16 0 0 2Z" fill="#fff3c4"/><path d="M0-15 2-2 12 0 2 2 0 15-2 2-12 0-2-2Z" fill="#fff"/><circle r="2.2" fill="#fff"/></g></g>').join('')+'</g>';
}
let serial=0;
function medal(id,level=0){
 if(!icons[id])id='reading';level=normalize(level);
 const uid='medal-'+(++serial),skin=appearance(level),rank=skin.rank,stars=level?rank+1:0;
 const light=level?skin.light:'#c6ccbe',dark=level?skin.dark:'#84917e',accent=level?skin.accent:'#d9dfd1';
 const prism=Math.min(1,Math.max(0,(level-rarities[5].level)/(rarities[6].level-rarities[5].level))),offsets=[0,.3,.49,.68,1];
 const ink=blend(level?skin.dark:'#657360','#1d2a66',prism),iconInk=blend(ink,'#fff6dc',prism);
 const stops=[light,dark,light,dark,light].map((color,i)=>'<stop offset="'+offsets[i]+'" stop-color="'+blend(color,radiant[i],prism)+'"/>').join('');
 const shine=radiant.map((color,i)=>'<stop offset="'+offsets[i]+'" stop-color="'+blend(light,color,prism)+'"/>').join('');
 const trim=prism?'url(#'+uid+'edge)':light;
 let points='',leaves='',ticks='';
 for(let i=0;i<24;i++){const a=i*Math.PI/12-Math.PI/2,r=i%2?81:92;points+=(120+Math.cos(a)*r)+','+(120+Math.sin(a)*r)+' ';}
 for(let i=0;i<8;i++){const y=164-i*10,x=52-Math.sin(i/8*Math.PI)*14;leaves+='<path d="M'+x+' '+y+'q-19-4-13-17 16 0 16 15M'+(240-x)+' '+y+'q19-4 13-17-16 0-16 15"/>';}
 for(let i=0;i<60;i++){ticks+='<path transform="rotate('+i*6+' 120 120)" d="M120 30v'+(i%5?3:7)+'"/>';}
 let starsSvg='';for(let i=0;i<stars;i++)starsSvg+='<path transform="translate('+(120+(i-(stars-1)/2)*16)+' 177) scale(.52)" d="m0-10 3 7 8 1-6 5 2 8-7-4-7 4 2-8-6-5 8-1z"/>';
 const outer=rank>=4?'<polygon points="'+points+'" fill="url(#'+uid+'metal)" fill-opacity="'+(1-prism)+'" opacity=".8"/>'+
  (prism?'<polygon points="'+points+'" fill="url(#'+uid+'edge)" opacity="'+prism+'" stroke="#fff" stroke-opacity=".6" stroke-width=".5"/>':''):'';
 const crown=rank>=3?'<path d="m92 35-6-19 19 8 15-18 15 18 19-8-6 19z" fill="url(#'+uid+(prism?'edge':'metal')+')" stroke="'+(prism?'#fff6dc':light)+'"/>':'';
 const gem=rank>=5?'<path d="m120 2 9 12-9 12-9-12z" fill="'+(prism?'url(#'+uid+'fire)':accent)+'"/>'+(prism?'<g opacity="'+prism+'"><path d="m120 2-9 12 9-3 9 3z" fill="#fff" opacity=".55"/><path d="m120 2 0 24m-9-12 9-3 9 3" stroke="#fff" stroke-width=".8" fill="none"/></g>':''):'';
 return '<svg class="medal-svg" viewBox="0 0 240 254" role="img" aria-label="等级 '+level+' 勋章"><defs>'+
 '<linearGradient id="'+uid+'metal" x1="0" y1="0" x2="1" y2="1">'+stops+'</linearGradient>'+
 '<linearGradient id="'+uid+'shine" x1="0" y1="0" x2="1" y2="1">'+shine+'</linearGradient>'+
 '<radialGradient id="'+uid+'core"><stop stop-color="'+dark+'" stop-opacity="'+(level?'.14':'.06')+'"/><stop offset="1" stop-color="#f5f3e7"/></radialGradient>'+(prism?crystalDefs(uid,prism,light,dark):'')+'</defs>'+(prism?crystalHalo(uid,prism):'')+
 '<path d="m74 172-6 67 26-13 15 21 17-67M166 172l6 67-26-13-15 21-17-67" fill="'+(prism?'url(#'+uid+'ribbon)':dark)+'" stroke="'+(prism?'url(#'+uid+'edge)':light)+'" stroke-opacity="'+(.45+.25*prism)+'"/>'+
 '<path d="m81 178-5 47 16-8 12 17 11-53m44-3 5 47-16-8-12 17-11-53" fill="none" stroke="'+(prism?'url(#'+uid+'fire)':light)+'" opacity="'+(.35+.2*prism)+'"/>'+outer+
 '<g opacity="'+(1-prism)+'"><circle cx="120" cy="120" r="87" fill="#fffef7" stroke="url(#'+uid+'metal)" stroke-width="'+(3+rank)+'"/>'+
 '<g fill="none" stroke="'+ink+'" stroke-width="1" opacity=".5">'+ticks+'</g>'+
 '<circle cx="120" cy="120" r="73" fill="url(#'+uid+'core)" stroke="url(#'+uid+'metal)" stroke-width="2"/>'+
 '<circle cx="120" cy="120" r="67" fill="none" stroke="'+ink+'" stroke-opacity=".22" stroke-dasharray="'+(rank>=3?'2 4':'50 8')+'"/></g>'+
 (prism?crystalBody(uid,prism):'')+
 '<g fill="'+(prism?'url(#'+uid+'glass)':dark)+'" stroke="'+trim+'" stroke-width=".7">'+leaves+'</g>'+crown+gem+
 '<path d="m120 50 5 7-5 7-5-7z" fill="'+(prism?'url(#'+uid+'fire)':light)+'"/>'+
 (prism?crystalIconGlow(uid,prism,icons[id]):'')+
 '<g transform="translate(120 115)" fill="none" stroke="'+iconInk+'" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">'+icons[id]+'</g>'+
 '<g fill="'+(prism?'#fff6dc':trim)+'"'+(prism?' stroke="#6b430c" stroke-width="1.6" stroke-opacity="'+prism+'" paint-order="stroke"':'')+'>'+starsSvg+'</g>'+
 '<path d="M82 190h76l6 15-6 14H82l-6-14z" fill="'+(prism?'url(#'+uid+'glass)':'#fffdf3')+'" stroke="url(#'+uid+(prism?'edge':'metal')+')"/>'+
 '<text x="120" y="210" fill="'+ink+'" text-anchor="middle" font-family="Georgia,serif" font-size="17" font-weight="bold">'+(level?'LV '+level:'未点亮')+'</text>'+
 '<text x="120" y="249" fill="'+ink+'" opacity=".85" text-anchor="middle" font-family="system-ui,sans-serif" font-size="8" letter-spacing="3">'+(level?rarities[rank].caption:'AD ASTRA')+'</text>'+(prism?crystalSparkles(prism):'')+'</svg>';
}
window.BookMedals={render:medal,rarities,material:value=>{const level=normalize(value);return level?rarities[appearance(level).rank].name+(level>=rarities.at(-1).level?' · 最高稀有度':''):'等待点亮';}};
})();
