export function underwater(store) {
  const toggle = document.querySelector('#animated-water');
  const status = document.querySelector('#water-state');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const contrast = matchMedia('(forced-colors: active)');
  toggle.checked = store.get('animatedBackground', true) !== false;
  let canvas, draw, renderer, frame, slow = false, useCPU = false;
  let economy = navigator.hardwareConcurrency<=2 || navigator.deviceMemory<=2;
  const capable = !economy;
  // keep animating at low frame rates by default; still defaults off for reduced-motion users
  let preference = store.get('keepWaterMoving', null) ?? !motion.matches;
  const speed = document.querySelector('#water-speed');
  const force = document.querySelector('#water-force');
  let last, start, count, bad, time = 0;

  function createCanvas() {
    canvas = document.createElement('canvas');
    canvas.id = 'water';
    canvas.setAttribute('aria-hidden', 'true');
  }

  function initGL() {
    const gl = canvas.getContext('webgl', {alpha:false, antialias:false, depth:false, powerPreference:'low-power'});
    if (!gl) throw Error('WebGL unavailable');
    const program = gl.createProgram();
    function shader(type, source) {
      const s = gl.createShader(type);
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s));
      gl.attachShader(program, s);
      gl.deleteShader(s);
    }
    shader(gl.VERTEX_SHADER, `
      attribute vec2 p;
      varying vec2 uv;
      void main(){uv=p*vec2(.5,-.5)+.5;gl_Position=vec4(p,0.,1.);}`);
    shader(gl.FRAGMENT_SHADER, `
      precision highp float;
      varying vec2 uv;
      uniform float t, aspect;
      float hash(vec2 p){
        vec3 q=fract(p.xyx*vec3(.1031,.1030,.0973));
        q+=dot(q,q.yzx+33.33);
        return fract((q.x+q.y)*q.z);
      }
      float noise(vec2 p){
        vec2 i=floor(p), f=fract(p);
        f=f*f*(3.-2.*f);
        return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),
                   mix(hash(i+vec2(0,1)),hash(i+1.),f.x),f.y);
      }
      void main(){
        float y=uv.y;
        float x=(uv.x-.38)*aspect;
        float a=(x+.24*y)/(.44+y);
        float light=exp(-1.7*x*x-2.9*y);
        vec3 col=mix(vec3(.005,.065,.22),vec3(.015,.52,.78),pow(1.-y,1.65));
        col+=vec3(.13,.30,.23)*light;
        // Project a shifting band of surface light through the water column.
        float bend=.075*sin(a*2.+t*.88)+.021*sin(a*5.-t*.65);
        float broad=noise(vec2(5.*(a+bend),t*.38));
        float fine=noise(vec2(19.*(a+bend*.6)-t*.42,t*.53));
        float threads=noise(vec2(57.*a+t*.58,t*.7));
        float rays=pow(.54*broad+.33*fine+.13*threads,2.);
        col+=vec3(.48,.85,1.)*rays*exp(-2.6*y-.42*a*a);
        // Perspective-compressed ripples near the surface.
        vec2 p=vec2(5.*x,1.6)/(.19+y);
        float wave=noise(p+vec2(t*.42,-t*.27));
        float crest=noise(p*2.1+wave*2.+vec2(-t*.5,t*.36));
        col+=vec3(.54,.85,.96)*smoothstep(.44,.9,crest)*exp(-14.*y)*(.4+light);
        vec2 dust=vec2(x,y)*16.+vec2(.25*sin(t*.45+y*8.),t*.39);
        vec2 cell=floor(dust);
        vec2 d=fract(dust)-.15-.7*vec2(hash(cell),hash(cell+7.));
        col+=vec3(.56,.86,1.)*(1.-smoothstep(.0,.047,length(d)))*pow(hash(cell+2.),4.);
        // Forward scattering around the sun and narrow refracted shafts.
        float sun=length(vec2(x,y+.045));
        float sweep=a+.14*sin(.78*t)+.05*sin(1.28*t+a*2.);
        float shaft=noise(vec2(9.*sweep+bend*1.5,t*.32+8.));
        float fan=exp(-75.*pow(abs(sweep-.29),2.))+.68*exp(-120.*pow(abs(sweep+.44),2.));
        col+=vec3(.23,.55,.69)*fan*exp(-2.1*y)*(.45+.55*fine);
        col+=vec3(.95,.84,.61)*(.86*exp(-10.*sun)+.26*exp(-3.7*sun));
        col+=vec3(.43,.75,.82)*pow(shaft,4.)*exp(-2.2*y-.55*a*a);
        gl_FragColor=vec4(col,1.);
      }`);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);
    const pos=gl.getAttribLocation(program,'p');
    gl.enableVertexAttribArray(pos);
    gl.vertexAttribPointer(pos,2,gl.FLOAT,false,0,0);
    const clock=gl.getUniformLocation(program,'t'), ratio=gl.getUniformLocation(program,'aspect');
    canvas.addEventListener('webglcontextlost', () => {
      useCPU=true;
      canvas.remove();
      draw=null;
      refresh();
    });
    renderer='WebGL';
    return t => {
      gl.viewport(0,0,canvas.width,canvas.height);
      gl.uniform1f(clock,t);
      gl.uniform1f(ratio,canvas.width/canvas.height);
      gl.drawArrays(gl.TRIANGLES,0,3);
    };
  }

  function init2D() {
    const still={ naturalWidth: 0 };   // no photo backdrop in the default theme; gradient + beams only
    const c=canvas.getContext('2d',{alpha:false});
    if (!c) return null;
    renderer='Canvas 2D';
    return t => {
      const w=canvas.width,h=canvas.height;
      c.setTransform(w,0,0,h,0,0);
      const sea=c.createLinearGradient(0,0,0,1);
      sea.addColorStop(0,'#39d8f7'); sea.addColorStop(.38,'#087bb5'); sea.addColorStop(1,'#02153c');
      c.fillStyle=sea; c.fillRect(0,0,1,1);
      if (still.naturalWidth) c.drawImage(still,0,0,1,1);
      for(let i=0;i<22;i++){
        const x=.04+i*.043+.075*Math.sin(t*.86+i*.35);
        c.setTransform(w,0,(x-.48+.10*Math.sin(t*.82))*w*1.45,h,x*w,0);
        const width=.018+.04*(1+Math.sin(i*9));
        const beam=c.createLinearGradient(-width,0,width,0);
        beam.addColorStop(0,'#afffff00'); beam.addColorStop(.5,'#dcffff55'); beam.addColorStop(1,'#afffff00');
        c.fillStyle=beam; c.globalAlpha=.62+.36*Math.sin(i+t*.94);
        c.fillRect(-width,0,width*2,1);
      }
      c.globalAlpha=1; c.setTransform(w,0,0,h,0,0);
      const fade=c.createLinearGradient(0,0,0,1);
      fade.addColorStop(0,'#00194400'); fade.addColorStop(1,'#001336ad');
      c.fillStyle=fade; c.fillRect(0,0,1,1);
    };
  }

  function stop(reason) {
    cancelAnimationFrame(frame);
    canvas?.remove();
    status.textContent=(toggle.checked?'Shader still':'Original skin')+' · '+reason;
  }

  function tick(now) {
    if (now-last >= 1000/(economy ? 12 : 30)-1) {
      time+=Math.min(now-last,500)/1000 * Number(speed?.value || 1);
      last=now;
      draw(time);
      count++;
    }
    if (now-start >= 2500) {
      const fps=count*1000/(now-start);
      const minimum = economy && force?.checked ? 3 : economy ? 6 : 18;
      bad = fps < minimum ? bad+1 : 0;
      if (bad>=2 && !(economy && preference === true)) {
        if (!economy) {
          economy=true;
          return refresh();
        }
        if (force) force.checked = false;
        slow=true;
        return stop('low frame rate');
      }
      status.textContent=renderer+(economy?' · low power · ':' · ')+Math.round(fps)+' fps';
      start=now;
      count=0;
    }
    frame=requestAnimationFrame(tick);
  }

  function refresh() {
    cancelAnimationFrame(frame);
    const theme = document.body.dataset.theme;
    const fire = theme === 'redchanit' || theme === 'viosarcade';
    document.body.classList.remove('fire-active');
    document.body.classList.toggle('ocean', !theme && toggle.checked);
    if (force) force.checked = preference ?? (capable && !slow && !motion.matches && !contrast.matches);
    if (theme) {
      canvas?.remove();
      if (!fire) return;
      const enabled = toggle.checked && !document.hidden && !contrast.matches &&
        (!motion.matches || force?.checked);
      document.body.classList.toggle('fire-active', enabled);
      status.textContent = enabled ? 'Animated GIF' : !toggle.checked ? 'Off' : 'Animation paused';
      return;
    }
    if (!toggle.checked) return stop('off');
    if ((motion.matches && !force?.checked) || contrast.matches) return stop('system display preference');
    if (document.hidden) return stop('tab hidden');
    if (slow) return stop('low frame rate');
    if (!draw) {
      createCanvas();
      if (!useCPU) {
        try { draw=initGL(); }
        catch (error) { console.info(error.message); createCanvas(); }
      }
      if (!draw) draw=init2D();
      if (!draw) return stop('renderer unavailable');
    }
    const budget=economy ? 120000 : 640000;
    const scale=Math.min(1,Math.sqrt(budget/(innerWidth*innerHeight)));
    canvas.width=Math.max(1,Math.round(innerWidth*scale));
    canvas.height=Math.max(1,Math.round(innerHeight*scale));
    document.body.prepend(canvas);
    status.textContent=renderer+' · animated';
    draw(time);
    start=last=performance.now();
    count=bad=0;
    frame=requestAnimationFrame(tick);
  }
  toggle.addEventListener('change',()=>{
    store.set('animatedBackground',toggle.checked);
    slow=false;
    refresh();
  });
  if (force) {

    force.disabled = !toggle.checked;
    toggle.addEventListener('change', () => { force.disabled = !toggle.checked; });
    force.addEventListener('change', () => {
      preference = force.checked; store.set('keepWaterMoving', preference);
      slow = false;
      refresh();
    });
  }
  for (const query of [motion,contrast]) query.addEventListener('change',refresh);
  document.addEventListener('visibilitychange',refresh);
  window.addEventListener('resize',refresh);
  refresh();
  return refresh;
}


