import zlib from 'node:zlib'; import fs from 'node:fs'; import path from 'node:path';
const OUT=path.join(import.meta.dirname,'sprites'); fs.mkdirSync(OUT,{recursive:true});
export const P={core:'#0A0B0D',dark:'#15171C',mid:'#1E2026',cont:'#2E323C',smoke:'#464C5B',rim:'#626A7D',a1:'#FDE68A',a2:'#F59E0B',a3:'#B45309',t1:'#99F6E4',t2:'#14B8A6',t3:'#0F766E',flash:'#E2E8F0'};
const crcT=[...Array(256)].map((_,n)=>{for(let k=0;k<8;k++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0});
const crc=b=>{let c=~0>>>0;for(const x of b)c=crcT[(c^x)&255]^(c>>>8);return(~c)>>>0};
function png(g){const raw=Buffer.alloc((g.w*4+1)*g.h);for(let y=0;y<g.h;y++)for(let x=0;x<g.w;x++){const c=g.get(x,y);if(!c)continue;const o=y*(g.w*4+1)+1+x*4;const n=parseInt(P[c].slice(1),16);raw[o]=n>>16;raw[o+1]=n>>8&255;raw[o+2]=n&255;raw[o+3]=255}
 const ch=(t,d)=>{const b=Buffer.concat([Buffer.from(t),d]);const l=Buffer.alloc(4);l.writeUInt32BE(d.length);const c=Buffer.alloc(4);c.writeUInt32BE(crc(b));return Buffer.concat([l,b,c])};
 const h=Buffer.alloc(13);h.writeUInt32BE(g.w,0);h.writeUInt32BE(g.h,4);h[8]=8;h[9]=6;
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),ch('IHDR',h),ch('IDAT',zlib.deflateSync(raw)),ch('IEND',Buffer.alloc(0))])}
class Grid{constructor(w,h){this.w=w;this.h=h;this.d=Array(w*h).fill(null)}
 get(x,y){return x<0||y<0||x>=this.w||y>=this.h?null:this.d[y*this.w+x]}
 set(x,y,c){if(x>=0&&y>=0&&x<this.w&&y<this.h)this.d[y*this.w+x]=c}}
class Mask extends Grid{
 poly(pts){for(let y=0;y<this.h;y++)for(let x=0;x<this.w;x++){let s=false;const X=x+.5,Y=y+.5;for(let i=0,j=pts.length-1;i<pts.length;j=i++){const[a,b]=pts[i],[c,d]=pts[j];if((b>Y)!==(d>Y)&&X<(c-a)*(Y-b)/(d-b)+a)s=!s}if(s)this.set(x,y,1)}return this}
 stroke(pts,w0,w1){const q=[pts[0],...pts,pts.at(-1)];const N=60;for(let i=1;i<q.length-2;i++)for(let k=0;k<=N;k++){const t=k/N,[a,b,c,d]=[q[i-1],q[i],q[i+1],q[i+2]];const f=n=>.5*(2*b[n]+(c[n]-a[n])*t+(2*a[n]-5*b[n]+4*c[n]-d[n])*t*t+(3*b[n]-a[n]-3*c[n]+d[n])*t**3);const X=f(0),Y=f(1),u=(i-1+t)/(q.length-3),r=(w1+(w0-w1)*(1-u**1.5))/2;this.set(Math.floor(X),Math.floor(Y),1);for(let y=Math.floor(Y-r);y<=Y+r;y++)for(let x=Math.floor(X-r);x<=X+r;x++)if(Math.hypot(x+.5-X,y+.5-Y)<=r)this.set(x,y,1)}return this}
}
// light comes from upper-left; interior sinks to near-black so the eyes own the contrast
const S=(pts,ox,oy,k)=>pts.map(([x,y])=>[x*k+ox,y*k+oy]);
const lay=(g,m,c,only)=>m.d.forEach((v,i)=>{if(v&&(!only||g.d[i]))g.d[i]=c});
const mk=g=>new Mask(g.w,g.h);
const st=(g,c,p,a,b,only)=>lay(g,mk(g).stroke(p,a,b),c,only);
const pl=(g,c,p,only)=>lay(g,mk(g).poly(p),c,only);
// vertical brush streak of smoke: solid root, broken fading tip; only behind what is already drawn
const wisp=(g,x,y,l,lean=0)=>{for(let j=0;j<l;j++){const u=j/l,X=Math.round(x+lean*u*u*l/6);if(u>.75&&j%2)continue;const c=u<.35?'dark':u<.65?'cont':'smoke';if(!g.get(X,y-j))g.set(X,y-j,c);if(u<.35&&!g.get(X+1,y-j))g.set(X+1,y-j,'dark')}};
// thin broken rim so black survives on the dark theme
const rim=(g,split,seg=14,on=11)=>{const o=g.d.slice(),at=(x,y)=>x<0||y<0||x>=g.w||y>=g.h?null:o[y*g.w+x],body=c=>c==='core'||c==='dark';
 for(let y=0;y<g.h;y++)for(let x=0;x<g.w;x++){if(!body(at(x,y)))continue;if(!at(x+1,y)&&y%seg<on&&body(at(x-1,y))&&body(at(x-2,y)))g.set(x,y,y<split?'rim':'smoke')}};
// open hand: palm plus three separated fingers, pixel-placed so gaps never close
function hand(g,[X,Y],k,c,dir){const x=Math.round(X),y=Math.round(Y),L=k>.8?[4,7,5]:[3,4,3];for(let i=-1;i<2;i++)for(let j=0;j<2;j++)g.set(x+i,y+j,c);L.forEach((l,n)=>{for(let j=0;j<l;j++)g.set(x+(n-1)*2*-dir,y+2+j,c)})}
function full(H,view='front',eye='flash'){const q=view==='three';const g=new Grid(48,H),k=H/96,kx=Math.min(1,k*1.15),o=24-24*kx;const T=p=>p.map(([x,y])=>[x*kx+o,y*k]);const w=v=>Math.max(1.3,v*kx);
 // far arm, mostly hidden behind the body
 const far=q?[[28.5,23],[30.5,34],[31.5,46],[35,56],[37,65]]:[[29.5,23],[32,34],[32.4,47],[34.4,59],[34.2,69]];st(g,'dark',T(far),w(2.8),w(1.8));
 // legs: weight on the near one, the far one trails and crosses inward
 st(g,'core',T([[25.5,44],[28.5,56],[28,69],[30.5,82],[31,91]]),w(4.6),w(1.9));pl(g,'core',T([[29.8,88],[32.2,88],[34,92],[37,95],[29.5,95]]));
 st(g,'core',T([[21,44],[18.5,56],[20.5,69],[19,82],[19,91]]),w(4.8),w(2));pl(g,'core',T([[17.8,88],[20.2,88],[20.5,95],[10,95],[13,93]]));
 // torso: narrow shoulders, ribcage, pinched waist
 pl(g,'core',T([[21.6,14],[24.6,14],[25.2,19],[29.5,21],[31,24],[29,31],[26,36.5],[25.6,41],[28,45.5],[23.5,49],[18.6,46.5],[20.6,41],[20,36],[17.2,31],[16.4,25],[17.6,21.5],[21.4,19]]));
 // near arm hangs past the knee
 st(g,'core',T([[17.4,23],[14.6,33],[14.8,46],[12.8,58],[13.6,70]]),w(2.9),w(1.7));
 pl(g,'core',T(q?[[18.4,7],[20.4,4.4],[24,4],[27,6.2],[28,10],[27.4,13.6],[26,16.6],[24.2,16.4],[20.4,13.4],[18.4,10.4]]:[[18.6,7],[20.4,4.4],[23.6,4],[26.4,6.4],[27,10],[25.4,13.6],[23.4,16.4],[21.6,16],[19.2,12.6]]));
 for(const[c,p,a]of[['cont',[[20,49],[18.8,57],[20.2,65]],1.6,1],['cont',[[27,51],[28.8,59],[28.4,66]],1.3,1],['cont',[[14.8,34],[15,45]],1,1],['dark',[[20.4,71],[19.4,84]],1,1],['dark',[[29,72],[30.6,85]],1,1]])st(g,c,T(p),k<.8?1:a,1,true);
 const [[rx,ry]]=T([[q?26:24,23]]);const RB=k>.8?[[0,6,'smoke'],[3,6,'smoke'],[6,5,'cont'],[9,4,'cont']]:[[0,5,'smoke'],[3,4,'cont']];
 for(const[dy,l,c]of RB)for(let i=0;i<l;i++)g.set(Math.round(rx)-i,Math.round(ry)+dy+(i===0?0:i<l-1?1:0),c);
 rim(g,H*.36);
 hand(g,T([far[4]])[0],k,'dark',1);hand(g,T([[13.6,70]])[0],k,'core',-1);
 for(const[x,y,l,d]of[[19,7,8,-1],[21,5,5,0],[23,5,5,0],[25,6,6,1],[27,21,13,0],[30,24,16,1],[17,23,12,-1],[13,40,15,-1],[16,58,12,-1],[33,58,17,1],[31,46,12,1],[12,66,10,-1],[17,80,14,-1],[13,93,7,-1]]){const[[X,Y]]=T([[x,y]]);wisp(g,Math.round(X),Math.round(Y),Math.round(l*k),d)}
 const[[a,b],[c]]=T(q?[[22.6,10],[26,10]]:[[20.4,10],[24.6,10]]);g.set(Math.round(a),Math.round(b),eye);g.set(Math.round(c),Math.round(b),eye);
 return g}
const EX={neutral:[['1'],['1'],{1:'flash'}],curious:[['11','11'],['1','1'],{1:'a1'}],happy:[['.1.','1.1'],['.1.','1.1'],{1:'a2'}],correct:[['11','22'],['11','22'],{1:'t1',2:'t2'}],thinking:[['111'],['11'],{1:'a1'}],confused:[['11','11'],['22'],{1:'a2',2:'a3'}],sad:[['..1','.12','12.'],['1..','21.','.21'],{1:'flash',2:'rim'}],surprised:[['111','1f1','111'],['11','ff','11'],{1:'a1',f:'flash'}]};
function head(n,e='neutral'){const g=new Grid(n,n),k=n/32,T=p=>S(p,0,0,k);
 pl(g,'core',T([[13,21],[20,21],[20,27],[26,30],[28,32],[5,32],[7,30],[13,27]]));
 pl(g,'core',T([[9,10],[12,7],[17,6],[22,7],[24.5,11],[24.5,16],[22,21.5],[18,25],[15.5,25],[11,21],[8.5,16]]));
 // slashes cut through the silhouette
 // slashes: shards tapered at both ends, sitting across the edge of the silhouette
 for(const q of[[[19,17.4],[24.5,13.6],[30,11.8],[25,16.2]],[[14,18.6],[8.5,20],[3.5,23.2],[9,22.2]],[[17,28.4],[22,25.8],[27.5,25],[22.5,27.8]]])pl(g,'core',T(q));
 for(const p of[[[10.5,11.5],[16,10],[20,8.6]],[[12,20.6],[17,19.8],[22,18.8]]])st(g,'cont',T(p),Math.max(1,.5*k),1,true);
 pl(g,'dark',T([[21.5,17],[24,12],[24,16],[21,21.5],[18.5,24]]),true);
 rim(g,n*.8,14,11);
 for(const[x,y,l,d]of[[9,13,10,-1],[11,9,6,-1],[13,8,7,0],[15,7,4,0],[17,7,6,0],[19,7,5,1],[21,9,8,1],[23,11,9,1],[7,30,7,-1],[10,29,6,0],[23,29,5,0],[26,30,6,1]])for(let q=0;q<k;q++)wisp(g,Math.round(x*k+q*2-1),Math.round(y*k+q*2),Math.round(l*k*(q?.6:1)),d);
 const[a,b,c]=EX[e],s=n>=64?2:1;const put=(r,x,y)=>r.forEach((row,j)=>[...row].forEach((ch,i)=>{if(c[ch])for(let u=0;u<s*s;u++)g.set(Math.round(x*k)+i*s+u%s,Math.round(y*k)+j*s+(u/s|0),c[ch])}));put(a,12,15);put(b,20,15);return g}
const W=(n,g)=>fs.writeFileSync(path.join(OUT,n+'.png'),png(g));
const sil=g=>{const t=new Grid(g.w,g.h);t.d=g.d.map(c=>c?'core':null);return t};
const all={full_front:full(96),full_three_quarter:full(96,'three'),full_front_48x64:full(64),portrait_neutral:head(32),face_closeup:head(64)};
for(const e in EX)all['portrait_'+e]=head(32,e);
for(const n in all){const g=all[n];W(n,g);const e=[];g.d.forEach((c,i)=>{if(c&&(i%g.w===0||i%g.w===g.w-1||i<g.w))e.push(i%g.w+','+(i/g.w|0))});if(e.length)console.log('touches edge',n,e.join(' '))}
for(const n of['full_front','full_three_quarter','portrait_neutral'])W('sil_'+n,sil(all[n]));
