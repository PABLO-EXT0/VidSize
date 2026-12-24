// What the graphics card runs: the water, the number, the drops and the rope.
export const OFF = 1024;
export const RANGE = 5120;

export const COMMON = `
precision highp float;
uniform vec2 uR; uniform float uS, uT;
uniform sampler2D uWave, uNoise;
uniform vec4 uFx;                 // broken, block px, murk, glow
uniform vec3 uDark, uAvg, uLight, uVivid;
float d16(vec2 c){ return (c.x*65280.+c.y*255.)/65535.; }
vec2 row(float u, float r){
u = clamp(u,0.,1.)*255.; float i = floor(u), f = u-i;
vec4 a = texture2D(uWave, vec2((i+.5)/256.,r)), b = texture2D(uWave, vec2((i+1.5)/256.,r));
return vec2(mix(d16(a.rg),d16(b.rg),f), mix(d16(a.ba),d16(b.ba),f));
}
vec2 edges(float x){ return row(x/uR.x,.125)*${RANGE}. - ${OFF}.; }     // front, back
float slope(float x){ return (row(x/uR.x,.375).x-.5)*8.; }
float hash(vec2 p){ p = fract(p*vec2(123.34,456.21)); p += dot(p,p+45.32); return fract(p.x*p.y); }
float noise(vec2 p){ vec2 i = floor(p), f = p-i; f = f*f*(3.-2.*f); return texture2D(uNoise,(i+f+.5)/64.).r; }
// Broken video comes in blocks of different sizes, and they change their minds.
vec3 cell(vec2 p){
float B = uFx.y*2.; vec2 c = floor(p/B); float s = floor(uT*.8+hash(c)*9.)*.137;
if (hash(c+s) < .66){ B *= .5; c = floor(p/B); if (hash(c+3.7+s) < .3){ B *= .5; c = floor(p/B); } }
return vec3((c+.5)*B, B);
}
// Where the smooth surface has turned to steps: every column stands at its own height and now and then jumps.
vec2 steps_(vec2 e, float x){
float S = uFx.y*1.5, i = floor(x/S); vec2 q = edges((i+.5)*S);
float s = floor(uT*.7+hash(vec2(i,2.))*6.), o = floor((hash(vec2(i,s*.31+1.)))*3.99)-1.5;
float y = floor((q.x+o*S*.5)/(S*.5)+.5)*S*.5;
return mix(e, vec2(y,y-max(4.,(e.x-e.y)*.8)), uFx.x);
}
float luma(vec3 c){ return dot(c*c, vec3(.2126,.7152,.0722)); }
`;

export const QUAD = `attribute vec2 aP; void main(){ gl_Position = vec4(aP,0.,1.); }`;

export const WATER =
  COMMON +
  `
uniform sampler2D uFilm, uNext, uCaus, uAmb;
uniform vec4 uBox, uBoxN;         // where the picture lies: x, y, w, h
uniform vec4 uGeo;                // old line, floor, level, how wet
uniform vec4 uFy;                 // exposure, compare, split x, pouring
uniform vec4 uStr;                // stream: x, half width, top, end
uniform vec4 uFun;                // whirlpool: x, strength, phase, awake
uniform vec4 uRing[4];
uniform vec4 uZone;               // bottom text from y, right text from x, how much, line shown
uniform vec4 uTop;                // top text until y, 0, dim, how much
uniform vec4 uAt;                 // the number: left, right, foot, how much

vec3 pic(sampler2D s, vec4 b, vec2 p){
vec2 u = (p-b.xy)/b.zw;
u = 1.-abs(mod(u,2.)-1.);
return texture2D(s, u).rgb;
}
vec3 film(vec2 p, float next){ return next > .5 ? pic(uNext,uBoxN,p) : pic(uFilm,uBox,p); }
// Never brighter than k, so white words stay readable whatever plays behind them.
vec3 quiet(vec3 c, float k, float m){ float l = luma(c)/k; return c*mix(1., pow(1.+l*l,-.25), m); }

vec3 air(vec2 p, float top){
float h = max(0., top-p.y), k = clamp(h/max(top,1.),0.,1.), u = p.x/uR.x;
vec3 glow = texture2D(uAmb, vec2(u,.3)).rgb;
vec3 c = uDark*mix(1.02,.50,k);
c += glow*(.24*exp(-h/26.)+.13*exp(-h/110.)+.05*exp(-h/300.));
// Wet glass between the old line and the water: thin threads where it ran down.
float under = smoothstep(uGeo.x-1.,uGeo.x+16.,p.y)*uGeo.w;
float bend = (noise(vec2(p.x*.02,p.y*.012))-.5)*9.;
float s = noise(vec2((p.x+bend)*.21,p.y*.004+3.)), s2 = noise(vec2(p.x*.017+9.,p.y*.006));
c += (uLight*.5+glow*.5)*under*(smoothstep(.80,1.,s)*s2*.060*(.4+noise(vec2(p.x*.3,p.y*.05)))+.010*s2);
if (uZone.w > .003){
  float ly = uGeo.x+(noise(vec2(p.x*.024,1.5))-.5)*3.4+(noise(vec2(p.x*.13,5.5))-.5)*1.2, d = p.y-ly;
  float n = noise(vec2(p.x*.05,8.5)), n2 = noise(vec2(p.x*.4,2.5));
  c += uLight*uZone.w*(exp(-d*d*1.3)*(.22+.50*n)+step(0.,d)*exp(-d/5.)*.10*n2+step(0.,d)*exp(-d/30.)*.035);
}
return c;
}

vec3 body(vec2 p, float hf, float sl, float next, float still){
float d = max(0., p.y-hf), near = exp(-d/64.), far = exp(-d/300.);
vec2 o = vec2(sl*(44.*near+16.*far), 0.);
float wob = uFun.w*(1.-still);
o += vec2(sin(p.y*.019+uT*1.15)+.55*sin(p.y*.043-uT*1.7+p.x*.009), .75*sin(p.x*.015+uT*.95)+.3*sin(p.x*.037-uT*1.6))*(1.5+4.2*near)*wob;
float hit = 0.;
for (int i = 0; i < 4; i++){
  vec4 r = uRing[i];
  if (r.w > .004){ vec2 q = p-r.xy; float l = length(q), e = (l-r.z)/15.; float g = exp(-e*e)*r.w; o -= q/max(l,1.)*g*22.; hit += g*(e > 0. ? 1. : .35); }
}
// The whirlpool, seen from the side: a rope of air twisting down.
float fun = 0., funl = 0.;
if (uFun.y > .003){
  float x0 = uFun.x+(sin(d*.021-uFun.z*.62)*7.+sin(d*.047-uFun.z)*3.)*smoothstep(0.,120.,d);
  float R = (27.*exp(-d/58.)+9.*exp(-d/210.)+2.4)*uFun.y, e = (p.x-x0)/R;
  if (abs(e) < 3.4){
    float in_ = 1.-smoothstep(.82,1.04,abs(e)), a = asin(clamp(e,-1.,1.));
    float tw = sin(a*2.+d*.052-uFun.z*3.1)*.5+.5;
    fun = in_*(.10+.5*pow(abs(e),3.)+.36*tw*tw);
    funl = exp(-(abs(e)-1.)*(abs(e)-1.)*7.);
    o.x += e*exp(-e*e*.5)*26.*uFun.y+sin(a+d*.05-uFun.z*3.)*in_*18.;
  }
  fun *= smoothstep(uR.y+10.,uR.y-150.,p.y); funl *= smoothstep(uR.y,uR.y-160.,p.y)*uFun.y;
}
vec2 u = p+o;
vec3 c;
if (uFx.x > .002){
  vec3 b = cell(u); vec2 q = mix(u,b.xy,uFx.x);
  float e = b.z*.27;
  vec2 lag = (vec2(hash(b.xy+floor(uT*3.)),hash(b.yx+floor(uT*3.)+4.))-.5)*b.z*.7*uFx.x;
  c = (film(q+lag+vec2(-e,-e),next)+film(q+lag+vec2(e,-e),next)+film(q+lag+vec2(-e,e),next)+film(q+lag+vec2(e,e),next))*.25;
  vec2 g = abs(u-b.xy)/b.z;
  c *= 1.+uFx.x*((hash(b.xy)-.5)*.14-.10*smoothstep(.40,.5,max(g.x,g.y)));
  // Too few colours to go round.
  c = mix(c, floor(c*11.+.5)/11., uFx.x*.65);
} else {
  float ab = (1.2+3.2*near)*wob+.0;
  vec2 k = vec2(ab*(sl*3.+.45),0.);
  c = vec3(film(u-k,next).r, film(u,next).g, film(u+k,next).b);
}
c *= uFy.x;
float dep = clamp(d/max(uR.y-hf,1.),0.,1.);
if (still < .99){
  float live = 1.-still;
  vec2 cp = vec2(u.x+sl*60.,u.y);
  float a1 = texture2D(uCaus, vec2(cp.x/470.+uT*.013,cp.y/760.-uT*.010)).r, a2 = texture2D(uCaus, vec2(cp.x/390.-uT*.016+.3,cp.y/610.+uT*.007)).g;
  float ca = min(a1,a2); ca *= ca*2.6;
  float q = (p.x+d*.42)*.0065;
  float sh = sin(q*1.7+uT*.21)+sin(q*2.9-uT*.17)+sin(q*5.3+uT*.12)*.7+sin(q*11.-uT*.33)*.35;
  sh = smoothstep(.35,2.5,sh);
  float reach = exp(-d/250.);
  vec3 lit = mix(uLight,uVivid,.25);
  c *= 1.+(ca*1.5*reach+sh*.62*reach)*live;
  c += lit*(ca*.075+sh*.055)*reach*live;
  // Darker as it gets deeper.
  vec3 deep = uDark*.95+uAvg*.07;
  c = mix(c, deep, (.10+.50*dep*dep)*live);
  c *= 1.-.20*dep*live;
  // Light gathers right under the skin.
  vec3 rim = mix(uLight,c*2.2,.35);
  c += rim*(.20*exp(-d/7.)+.10*exp(-d/26.))*live;
}
c = mix(c, c*.55+uLight*.55, clamp(fun,0.,1.)*.85);
c += uLight*(funl*.20+hit*.34);
return c;
}

// The surface itself, lying between the front glass and the back wall.
vec3 sheet(vec2 p, float hf, float hb, float sl, float next){
float span = hf-hb, v = clamp((p.y-hb)/(abs(span) < .5 ? .5 : span),0.,1.);
float t = uT;
float z = 1./(.30+v), far = z*.62;
float a = noise(vec2(p.x*.012*far+t*.30,z*2.6-t*.34)), b = noise(vec2(p.x*.031*far-t*.52,z*5.2+t*.46+7.)), n3 = noise(vec2(p.x*.075*far+t*.9,z*9.-t*.8));
float n = a*.48+b*.34+n3*.18;
vec3 c;
if (span > 0.){
  // Looking down on it: the lit water below shows through, the dark air above mirrors in the far side of each ripple.
  vec3 w = film(vec2(p.x+sl*40.+(n-.5)*60., hf+14.+(1.-v)*46.), next)*uFy.x;
  vec3 sky = uDark*1.1+texture2D(uAmb,vec2(p.x/uR.x,.25)).rgb*.22;
  float tip = smoothstep(.40,.62,n+sl*.4);
  c = mix(w*1.22+uLight*.05, sky, clamp(mix(.62,.20,v)+(.5-tip)*.55,0.,.92));
  float glint = smoothstep(.63,.80,n+sl*.5);
  c += mix(uLight,uVivid,.12)*glint*(.34+.30*(1.-v));
  c += uLight*exp(-(p.y-hb)/1.)*.46*(.55+.6*a);
  c *= 1.-.34*smoothstep(.70,1.,v);
} else {
  // Seen from below it is a mirror.
  c = film(vec2(p.x+sl*50.+(n-.5)*30., 2.*hb-p.y+8.), next)*uFy.x*1.12+uLight*(.06+.22*smoothstep(.55,.8,n));
}
return c;
}

void main(){
vec2 p = vec2(gl_FragCoord.x, uR.y*uS-gl_FragCoord.y)/uS;
vec2 e = edges(p.x); float hf = e.x, hb = e.y, sl = slope(p.x);
if (uFx.x > .002){ vec2 s = steps_(e,p.x); hf = s.x; hb = s.y; sl *= 1.-uFx.x; }
float still = uFy.y, top = min(hf,hb), bot = max(hf,hb), aa = uS*.85;
float next = 0.;
if (uFy.w > .5){ float ed = row(p.x/uR.x,.625).y*${RANGE}.-${OFF}.; next = p.y < ed ? 1. : 0.; }
vec3 c = vec3(0.);
float inTop = clamp((p.y-top)*aa+.5,0.,1.), inBody = clamp((p.y-bot)*aa+.5,0.,1.);
if (inTop < 1.) c = air(p, top);
// What pours in from above.
if (uFy.w > .5 && p.y < bot){
  float wv = noise(vec2(p.y*.012-uT*5.,3.))-.5, x = p.x-uStr.x-wv*14.;
  float w = uStr.y*(1.+.35*smoothstep(0.,uR.y,p.y)*(noise(vec2(p.y*.03-uT*9.,1.))-.2)), ed = abs(x)/max(w,1.);
  float a = (1.-smoothstep(.86,1.,ed))*smoothstep(uStr.z,uStr.z+60.,p.y)*(1.-smoothstep(uStr.w-26.*(1.-ed*ed)-4.,uStr.w,p.y));
  if (a > .002){
    vec3 s = film(vec2(uR.x*.5+x*2.4,p.y*.5+uR.y*.35+sin(x*.2)*12.),1.)*uFy.x*1.15;
    float str = noise(vec2(x*.23,p.y*.006-uT*7.));
    s += uLight*(.26*pow(ed,4.)+.20*smoothstep(.62,.9,str));
    c = mix(c,s,a);
  }
}
if (inTop > 0. && inBody < 1.) c = mix(c, sheet(p,hf,hb,sl,next), inTop*(1.-still));
if (inBody > 0.){
  vec3 w;
  if (still > .001){
    // Two pictures of the same moment, parted by an upright waterline.
    float x0 = uFy.z+(row(p.y/uR.y,.625).x*${RANGE}.-${OFF}.), d = p.x-x0;
    float bend = exp(-abs(d)/16.)*13.*sign(d);
    float side = step(0.,d);
    vec2 q = vec2(p.x-bend*still,p.y);
    vec3 a = body(p,hf,sl,0.,still);
    vec3 b = side > .5 ? pic(uNext,uBoxN,q) : pic(uFilm,uBox,q);
    w = mix(a,b,still);
    w *= 1.-.32*exp(-max(d,0.)/9.)*side*still;
    w += (uLight*.92-w*.4)*exp(-d*d/2.6)*still;
    w += uLight*.10*exp(-abs(d)/22.)*still;
  } else w = body(p,hf,sl,next,0.);
  c = mix(c,w,inBody);
}
// Where the water climbs the glass: a bright thread with a dark one under it. It glints where the wave tips.
if (still < .99){
  float q = sqrt(1.+sl*sl), d = (p.y-hf)/q;
  float gl = .52+.48*noise(vec2(p.x*.013-uT*.34,uT*.13+2.))+clamp(-sl*1.3,-.35,.9);
  float th = 1.-still;
  c *= 1.-.42*exp(-(d-2.7)*(d-2.7)/2.4)*th;
  c = mix(c, uLight*1.02, clamp(exp(-d*d/1.05)*gl,0.,1.)*.92*th*(1.-.4*uFx.x));
  c += uLight*exp(-abs(d)/9.)*.07*th*(1.+3.*uFx.w);
}
if (uFx.w > .003) c += (uLight*.10+c*.42)*uFx.w*smoothstep(bot-90.,bot+20.,p.y)*exp(-max(0.,p.y-bot)/260.);
if (uFx.z > .003){
  // Gone bad.
  float m = uFx.z*smoothstep(top-2.,top+6.,p.y);
  float n = noise(p*.012+vec2(uT*.06,-uT*.03))*.6+noise(p*.031-vec2(uT*.05,0.))*.4;
  float g = dot(c,vec3(.3,.55,.15));
  c = mix(c, vec3(.40,.36,.26)*(g*.75+.10+n*.17), m*.90);
}
// Glass: its edges catch a little light.
float side = min(p.x,uR.x-p.x);
c += uLight*(.05*exp(-side/5.)+.018*exp(-side/40.));
// Words lie here. The water behind them never gets brighter than they can bear.
float z = smoothstep(uZone.x-70.,uZone.x+8.,p.y), z2 = smoothstep(uZone.x-190.,uZone.x+30.,p.y), r = smoothstep(uZone.y-240.,uZone.y+20.,p.x);
float on = uZone.z*(1.-still);
float nx = smoothstep(uAt.x-110.,uAt.x-10.,p.x)*(1.-smoothstep(uAt.y+10.,uAt.y+110.,p.x)), ny = smoothstep(bot-2.,bot+14.,p.y)*(1.-smoothstep(uAt.z-6.,uAt.z+74.,p.y));
c = quiet(c,.17,nx*ny*uAt.w*(1.-still));
c = quiet(c,.085,z*on);
c *= 1.-.36*z2*on;
c = quiet(c,.10,r*on*.96);
c = quiet(c,.10,(1.-smoothstep(uTop.x-10.,uTop.x+46.,p.y))*max(on,uTop.w));
c *= 1.-uTop.z*.62;
c += (hash(gl_FragCoord.xy+fract(uT))-.5)*.011;
gl_FragColor = vec4(c,1.);
}`;

export const NUMV = `attribute vec2 aP; uniform vec2 uR; varying vec2 vP; void main(){ vP = aP; gl_Position = vec4(aP.x/uR.x*2.-1.,1.-aP.y/uR.y*2.,0.,1.); }`;
export const NUMF =
  COMMON +
  `
varying vec2 vP;
uniform sampler2D uNum, uCaus;
uniform vec4 uAt;                 // centre x, y, half w, half h
uniform vec4 uHow;                // cos, sin, shown, dive
uniform vec2 uFit;                // how much of the texture is used
uniform float uAwake;
vec2 local(vec2 p){ vec2 d = p-uAt.xy; d = vec2(d.x*uHow.x+d.y*uHow.y, d.y*uHow.x-d.x*uHow.y); return (d+uAt.zw)/(2.*uAt.zw); }
float ink(vec2 p, float blur){
vec2 u = local(p);
if (u.x < 0. || u.y < 0. || u.x > 1. || u.y > 1.) return 0.;
return texture2D(uNum, u*uFit, blur).a;
}
void main(){
vec2 p = vP; vec2 e = edges(p.x); float hf = e.x, hb = e.y, sl = slope(p.x);
if (uFx.x > .002){ vec2 s = steps_(e,p.x); hf = s.x; hb = s.y; sl *= 1.-uFx.x; }
float yc = mix(hb,hf,.56), show = uHow.z, dive = uHow.w;
float under = clamp((p.y-yc)*uS*.9+.5,0.,1.);
vec4 o = vec4(0.);
if (under < 1.){
  // Above: crisp, lit a little by the water near its foot.
  float a = ink(p,dive*3.), foot = exp(-(yc-p.y)/26.);
  vec3 c = mix(vec3(1.),uLight,.25*foot)*(1.-.16*exp(-(yc-p.y)/3.));
  o = vec4(c*a,a)*(1.-under);
}
if (under > 0.){
  float d = p.y-yc, dg = max(0.,p.y-hf);
  // Through the front glass things under water sit nearer: the picture jumps at the line and grows towards the walls.
  float jump = smoothstep(0.,2.,p.y-hf);
  float m = (p.x-uR.x*.5)*.026*jump;
  float ripple = (sin(p.y*.085-uT*2.3+p.x*.006)*1.9+sin(p.y*.041+uT*1.5)*2.6+sin(p.y*.21-uT*3.7+p.x*.02)*.7)*uAwake;
  float lens = sl*30.*exp(-dg/70.)+ripple*(.45+.55*smoothstep(0.,60.,dg));
  vec2 q = p+vec2(lens*jump-m,-dg*.035);
  // It breaks up too, but finely enough to stay readable.
  if (uFx.x > .002){ float B = uAt.w*.066, k = hash(floor(q/(B*2.))+floor(uT*.8)) < .3 ? 2. : 1.; vec2 b = (floor(q/(B*k))+.5)*B*k; b.x += (hash(vec2(floor(q.y/(B*2.)),floor(uT*1.7)))-.5)*B*1.6*step(.72,hash(vec2(floor(q.y/(B*2.)),floor(uT*1.3)+5.))); q = mix(q,b,uFx.x*smoothstep(0.,8.,dg)); }
  float f = (.35+abs(m)*.045+abs(sl)*3.)*jump*(1.-uFx.x*.5), bl = dive*3.5+.2*smoothstep(0.,120.,dg);
  vec3 a = vec3(ink(q-vec2(f,0.),bl),ink(q,bl),ink(q+vec2(f,0.),bl));
  // On the skin of the water in front of it: its own reflection.
  float inSheet = 1.-smoothstep(-.5,.5,p.y-hf);
  float n = noise(vec2(p.x*.05+uT*.7,p.y*.3-uT))-.5;
  float mir = ink(vec2(p.x+n*7.+sl*18.,2.*yc-p.y),1.);
  float ca = min(texture2D(uCaus,vec2(p.x/300.+uT*.02,p.y/470.)).r,texture2D(uCaus,vec2(p.x/260.-uT*.018,p.y/380.+.4)).g);
  vec3 tone = mix(vec3(1.),uLight,.45)*(.95+ca*.45-.09*smoothstep(0.,110.,dg));
  tone = mix(tone,mix(uLight,uVivid,.35),.10*smoothstep(0.,120.,dg));
  float solid = mix(.95,.93,inSheet);
  float shade = ink(p+vec2(0.,3.),5.2)*.42*(1.-dive);
  vec3 cov = max(a*solid,vec3(mir*.62*inSheet));
  float al = max(cov.g,max(cov.r,cov.b));
  vec4 w = vec4(tone*cov, mix(shade,1.,al));
  // The thread of water that clings to it.
  float cling = exp(-(p.y-yc-1.)*(p.y-yc-1.)/1.6)*ink(p,1.6);
  w.rgb = mix(w.rgb,uDark*.7,cling*.42);
  o += w*under;
}
gl_FragColor = o*show;
}`;

export const BITV = `attribute vec2 aP, aU; attribute vec4 aK; attribute vec2 aZ; uniform vec2 uR; varying vec2 vP, vU, vZ; varying vec4 vK;
void main(){ vP = aP; vU = aU; vK = aK; vZ = aZ; gl_Position = vec4(aP.x/uR.x*2.-1.,1.-aP.y/uR.y*2.,0.,1.); }`;
export const BITF =
  COMMON +
  `
varying vec2 vP, vU, vZ; varying vec4 vK;     // kind, alpha, seed, extra
uniform sampler2D uFilm; uniform vec4 uFy;
void main(){
float k = vK.x, a = vK.y; vec2 p = vP; vec4 o = vec4(0.);
if (k < .5){
  // A drop on the glass is a lens: it holds the whole picture, upside down.
  vec2 q = vU; q.x *= 1.+.55*max(0.,-q.y)*vK.w; q *= 1.12;
  float l = dot(q,q); if (l > 1.02) discard;
  float z = sqrt(max(0.,1.-l));
  vec3 c = texture2D(uFilm, vec2(.5-q.x*.40,.5-q.y*.42)).rgb*uFy.x*1.25;
  c = c*mix(.34,1.12,z)+uLight*(.20*smoothstep(.1,.95,q.y)*(1.-z)+.04);
  c += vec3(.95)*smoothstep(.30,.10,length(q-vec2(-.34,-.40)));
  float al = smoothstep(1.02,.80,l)*a;
  o = vec4(c*al,al);
} else if (k < 1.5){
  // The track it leaves.
  float al = (1.-vU.x*vU.x)*smoothstep(-1.,.9,vU.y)*a;
  o = vec4(uLight*al,al*.35);
} else if (k < 2.5){
  float l = dot(vU,vU); if (l > 1.) discard;
  float z = sqrt(1.-l); vec3 c = mix(texture2D(uFilm,vec2(.5-vU.x*.3,.5-vU.y*.3)).rgb*uFy.x*1.4,uLight,.42)*(.55+.6*z)+smoothstep(.4,.1,length(vU-vec2(-.3,-.35)))*.7;
  float al = smoothstep(1.,.7,l)*a; o = vec4(c*al,al);
} else if (k < 3.5){
  float l = length(vU); if (l > 1.) discard;
  float ring = smoothstep(.52,.93,l)*(1.-smoothstep(.93,1.,l));
  float al = (ring*(.62-.25*vU.y)+.07)*a;
  vec3 c = uLight*al+vec3(1.)*smoothstep(.30,.08,length(vU-vec2(-.36,-.40)))*.8*a;
  o = vec4(c,al*.8);
} else if (k < 4.5){
  // A float on the rope.
  vec2 s = vU*vZ; float R = vZ.y, h = vZ.x-R, d = length(vec2(max(abs(s.x)-h,0.),s.y))-R+.8;
  float al = clamp(.5-d*uS*.8,0.,1.); if (al <= 0.) discard;
  vec2 e = edges(p.x); float yc = mix(e.y,e.x,.56), v = clamp(s.y/R,-1.,1.);
  float z = sqrt(1.-v*v);
  vec3 red = vec3(1.,.29,.18);
  vec3 c = red*(.46+.66*z-.24*v)+vec3(1.,.80,.70)*smoothstep(.36,.05,abs(v+.44))*.62*smoothstep(1.,.5,abs(s.x)/vZ.x);
  c *= 1.-.45*smoothstep(h-1.,h+R,abs(s.x));
  c = mix(c,c*.55,smoothstep(.0,1.2,1.4-abs(s.x)));
  float dp = p.y-yc, sub = clamp(dp*uS+.5,0.,1.);
  vec3 wet = mix(c*.92,uAvg*.8+uDark*.4,.10+.60*(1.-exp(-max(dp-5.,0.)/40.)));
  c = mix(c,wet,sub);
  c += uLight*exp(-dp*dp/1.2)*.45;
  al *= mix(1.,mix(.80,.42,1.-exp(-max(dp-6.,0.)/40.)),sub);
  o = vec4(c*al,al)*a;
} else {
  float al = (1.-vU.y*vU.y)*a; vec2 e = edges(p.x); al *= p.y > mix(e.y,e.x,.56) ? .5 : 1.;
  o = vec4(vec3(1.,.72,.64)*al,al);
}
gl_FragColor = o;
}`;

// Light through a rippled surface, worked out once and then slid over itself.
export const CAUS = `precision highp float;
float cau(vec2 uv, float time){
vec2 p = mod(uv*6.28318530718,6.28318530718)-250., i = p; float c = 1.;
for (int n = 0; n < 5; n++){ float t = time*(1.-(3.5/float(n+1))); i = p+vec2(cos(t-i.x)+sin(t+i.y),sin(t-i.y)+cos(t+i.x)); c += 1./length(vec2(p.x/(sin(i.x+t)/.005),p.y/(cos(i.y+t)/.005))); }
c /= 5.; c = 1.17-pow(c,1.4); return clamp(pow(abs(c),8.),0.,1.);
}
void main(){ vec2 u = gl_FragCoord.xy/256.; gl_FragColor = vec4(cau(u,23.),cau(u,61.),0.,1.); }`;
