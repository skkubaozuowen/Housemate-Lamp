import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionController } from '../public/lib/controller.js';
import { createPlan } from '../public/lib/catalog.js';
import { createScenePlan, planLocal } from '../public/lib/planner.js';
import { BASE_LIGHT_COLORS } from '../public/lib/lamp-controls.js';
import { renderFrame } from '../public/lib/renderer.js';
import { DinoVoice } from '../public/lib/dino-voice.js';

class Renderer {
  setPlan(plan, rendering = {}) { this.plan = plan; this.rendering = rendering; }
  setPaused(value) { this.paused = value; }
  finish() { this.onComplete(this.plan); }
  frame() { return renderFrame(this.plan, 20000, this.rendering); }
}
function session(requestPlan = async () => { throw new Error('Unexpected AI request'); }) {
  const renderer = new Renderer();
  const controller = new SessionController({ renderer, requestPlan });
  return { controller, renderer };
}
const variants = [
  ['celebrate','default'], ['celebrate','quiet'], ['setback','default'], ['setback','renew'],
  ['rest','default'], ['rest','fulfilled'], ['upcoming','default'],
  ['mixed','bittersweet','open'], ['mixed','bittersweet','paired'], ['mixed','bittersweet','layered'],
  ['everyday','default']
];

test('basic commands change a static resting lamp without calling AI or locking scene palettes', async () => {
  const { controller:c, renderer:r } = session();
  c.setMode('ai');
  await c.submit('换成暖光');
  assert.equal(c.plan.responseType, 'idle');
  assert.deepEqual(c.baseLight, { color:'warm_white', brightness:1 });
  assert.deepEqual(r.rendering.idleColor, BASE_LIGHT_COLORS.warm_white);
  await c.submit('亮度设为50%');
  await c.submit('亮一点');
  assert.ok(Math.abs(c.baseLight.brightness - .6) < 1e-9);
  await c.submit('暗一点');
  assert.ok(Math.abs(c.baseLight.brightness - .5) < 1e-9);
  assert.equal(c.preferences.lockedPalette, null);
  assert.equal(c.source, 'local_rule');
  assert.deepEqual([...r.frame().slice(0,3)], BASE_LIGHT_COLORS.warm_white.map(channel => Math.round(channel * .5)));
});

test('AI lamp intent executes the baseline operation after receipt instead of its placeholder scene', async () => {
  const requests=[];
  const commands=[{color:'warm_white'},{color:'yellow'},{brightnessDelta:-.1}];
  const {controller:c,renderer:r}=session(async body=>{
    requests.push(structuredClone(body));
    return {plan:createPlan('clarify'),lampControl:commands.shift(),source:'ai',mode:'ai'};
  });
  c.setMode('ai'); c.controlLamp({brightness:.5});
  for(const [text,color,brightness] of [
    ['灯光暖色一点','warm_white',.5], ['换黄色','yellow',.5], ['这灯有些刺眼，柔和一些','yellow',.4]
  ]) {
    await c.submit(text,{fromVoice:true});
    assert.equal(c.plan.responseType,'acknowledge');
    r.finish();
    assert.equal(c.plan.responseType,'idle',text);
    assert.deepEqual(c.baseLight,{color,brightness},text);
    assert.equal(c.source,'ai');
    assert.equal(c.fallback,null);
  }
  assert.equal(requests.length,3);
  assert.deepEqual(requests[0].context.baseLight,{color:'white',brightness:.5});
  assert.deepEqual(requests[1].context.baseLight,{color:'warm_white',brightness:.5});
  assert.deepEqual(requests[2].context.baseLight,{color:'yellow',brightness:.5});
  assert.equal(requests[2].history.length,2,'Applied commands are not appended twice.');
  assert.equal(c.preferences.lockedPalette,null);
  const scene=createScenePlan('setback','default',{seed:42}); c.respond(scene);
  assert.deepEqual(renderFrame(c.plan,3000,r.rendering),renderFrame(scene,3000));
  r.finish();
  assert.deepEqual(c.baseLight,{color:'yellow',brightness:.4});
});

test('an AI control arriving during processing uses the same closure and wake lifecycle',async()=>{
  let done;
  const {controller:c,renderer:r}=session(()=>new Promise(resolve=>{done=resolve;}));
  c.setMode('ai'); c.controlLamp({color:'pink',brightness:.4});
  const pending=c.submit('先让这盏灯歇一会儿吧'); r.finish();
  assert.equal(c.phase,'processing');
  done({plan:createPlan('idle'),lampControl:{power:'off'},source:'ai',mode:'ai'}); await pending;
  assert.equal(c.plan.responseType,'farewell');
  r.finish();
  assert.equal(c.lightOn,false);
  assert.ok(r.frame().every(channel=>channel===0));
  c.wake({greet:false});
  assert.equal(c.lightOn,true);
  assert.deepEqual(c.baseLight,{color:'pink',brightness:.4});
});

test('AI basic dimming does not commit a tentative local motion repair before or after interpretation',async()=>{
  let done;
  const {controller:c,renderer:r}=session(()=>new Promise(resolve=>{done=resolve;}));
  c.setMode('ai');
  const before=structuredClone(c.preferences);
  const text='灯光太激烈了，柔和一些';
  const local=planLocal(text,{preferences:before});
  assert.equal(local.plan.responseType,'repair');
  assert.notEqual(local.preferences.speedScale,before.speedScale);
  const pending=c.submit(text);
  assert.deepEqual(c.preferences,before,'A tentative repair cannot change the receipt or later scene.');
  r.finish();
  done({plan:createPlan('idle'),lampControl:{brightnessDelta:-.1},preferences:local.preferences,source:'ai',mode:'ai'});
  await pending;
  assert.deepEqual(c.preferences,before,'Even legacy server preferences cannot leak through a basic action.');
  assert.deepEqual(c.baseLight,{color:'white',brightness:.9});
  const scene=createScenePlan('setback','default',{seed:42});
  c.respond(scene);
  assert.deepEqual(renderFrame(c.plan,3000,r.rendering),renderFrame(scene,3000));
});

test('late AI controls cannot overwrite a newer direct setting or an explicit goodbye',async()=>{
  for(const replacement of [{color:'blue'},{power:'off'}]) {
    let done,signal;
    const {controller:c,renderer:r}=session((_,requestSignal)=>{signal=requestSignal;return new Promise(resolve=>{done=resolve;});});
    c.setMode('ai');
    const pending=c.submit('我想换一种温暖些的灯光'); r.finish();
    c.controlLamp(replacement);
    done({plan:createPlan('idle'),lampControl:{color:'yellow'},source:'ai',mode:'ai'}); await pending;
    assert.equal(signal.aborted,true);
    if(replacement.power==='off') { assert.equal(c.plan.responseType,'farewell'); r.finish(); assert.equal(c.lightOn,false); }
    else assert.equal(c.baseLight.color,'blue');
  }
});

test('invalid or fallback AI actions never operate the baseline',async()=>{
  for(const result of [
    {lampControl:{color:'arbitrary_rgb'}}, {lampControl:{brightness:12}},
    {lampControl:{power:'off',unexpected:true}}, {lampControl:{}},
    {lampControl:{power:'off'},source:'demo',mode:'demo'},
    {lampControl:{power:'off'},retryable:true}
  ]) {
    const {controller:c,renderer:r}=session(async()=>({plan:createPlan('clarify'),source:'ai',mode:'ai',...result}));
    c.setMode('ai'); c.controlLamp({color:'pink',brightness:.4});
    await c.submit('我想要柔和一点的灯光'); r.finish();
    assert.equal(c.plan.responseType,'error');
    assert.equal(c.lightOn,true);
    assert.deepEqual(c.baseLight,{color:'pink',brightness:.4});
    assert.equal(c.fallback.reason,'invalid_output');
  }
});

test('restoring a saved idle light restores its exact color and brightness after later basic changes', () => {
  const { controller:c, renderer:r } = session();
  c.controlLamp({ color:'warm_white', brightness:.4 });
  const original = r.frame();
  c.saveScene();
  assert.notEqual(c.savedScenes[0].baseLight, c.baseLight);
  c.controlLamp({ color:'blue', brightness:.8 });
  assert.notDeepEqual(r.frame(), original);
  c.restoreScene(0);
  assert.deepEqual(c.baseLight, { color:'warm_white', brightness:.4 });
  assert.equal(c.lightOn, true);
  assert.deepEqual(r.frame(), original);
  assert.deepEqual(c.exportScene().rendering.idleColor, BASE_LIGHT_COLORS.warm_white);
  assert.equal(c.exportScene().rendering.idleBrightness, .4);
});

test('restoring a saved off idle stays dark and preserves the baseline for a later wake', () => {
  const { controller:c, renderer:r } = session();
  c.controlLamp({ color:'pink', brightness:.4 });
  c.controlLamp({ power:'off' }); r.finish(); c.saveScene();
  c.controlLamp({ color:'blue', brightness:.8 });
  c.respond(createScenePlan('rest', 'default'));
  const displayed = [];
  c.onChange = state => displayed.push({ lightOn:state.lightOn, brightness:c.rendering.idleBrightness });
  c.restoreScene(0);
  assert.deepEqual(displayed, [{ lightOn:false, brightness:0 }], 'Restoring off must not briefly display an on preview.');
  assert.deepEqual(c.baseLight, { color:'pink', brightness:.4 });
  assert.ok(r.frame().every(channel => channel === 0));
  c.setMode('ai');
  assert.equal(c.plan.responseType, 'idle', 'A later mode change must not replay the pre-restore scene over an off snapshot.');
  assert.equal(c.lightOn, false);
  assert.ok(r.frame().every(channel => channel === 0));
  c.wake({ greet:false });
  assert.equal(c.lightOn, true);
  assert.deepEqual([...r.frame().slice(0,3)], BASE_LIGHT_COLORS.pink.map(channel => Math.round(channel * .4)));
});

test('old idle snapshots and non-idle scenes keep their existing restore behavior', () => {
  const { controller:c, renderer:r } = session();
  c.controlLamp({ color:'warm_white', brightness:.4 }); c.saveScene();
  delete c.savedScenes[0].baseLight; delete c.savedScenes[0].lightOn;
  c.respond(createScenePlan('rest', 'fulfilled', { seed:42 })); c.saveScene();
  assert.equal(Object.hasOwn(c.savedScenes[1], 'baseLight'), false);
  assert.equal(Object.hasOwn(c.savedScenes[1], 'lightOn'), false);
  const expressive = renderFrame(c.plan, 3000, r.rendering);
  c.controlLamp({ color:'blue', brightness:.8 });
  c.restoreScene(0);
  assert.deepEqual(c.baseLight, { color:'blue', brightness:.8 });
  assert.equal(c.lightOn, true);
  assert.equal(c.plan.responseType, 'idle');
  c.controlLamp({ power:'off' }); r.finish();
  c.restoreScene(1);
  assert.equal(c.lightOn, true);
  assert.deepEqual(c.baseLight, { color:'blue', brightness:.8 });
  assert.deepEqual(renderFrame(c.plan, 3000, r.rendering), expressive);
});

test('restoring saved idle cancels an outstanding AI turn and ignores its late scene', async () => {
  let resolve, signal;
  const { controller:c, renderer:r } = session((_, requestSignal) => {
    signal = requestSignal;
    return new Promise(done => { resolve = done; });
  });
  c.controlLamp({ color:'warm_white', brightness:.4 }); c.saveScene();
  const original = r.frame();
  c.setMode('ai');
  const pending = c.submit('今天有点难过'); r.finish();
  assert.equal(c.phase, 'processing');
  c.restoreScene(0);
  assert.equal(signal.aborted, true);
  resolve({ plan:createScenePlan('celebrate'), source:'ai' }); await pending;
  assert.equal(c.plan.responseType, 'idle');
  assert.deepEqual(c.baseLight, { color:'warm_white', brightness:.4 });
  assert.deepEqual(r.frame(), original);
});

test('all eleven situation variants retain their original RGB composition then restore the chosen baseline', () => {
  for (const [type, expression, mixedMode] of variants) {
    const { controller:c, renderer:r } = session();
    c.controlLamp({ color:'warm_white', brightness:.5 });
    const original = createScenePlan(type, expression, { seed:42,
      ...(mixedMode ? {mixedMode} : {}), ...(mixedMode === 'layered' ? {feelingTertiary:'hope'} : {}) });
    c.respond(original);
    assert.equal(c.plan.paletteFamily, original.paletteFamily);
    assert.deepEqual(renderFrame(c.plan, 3000, r.rendering), renderFrame(c.plan, 3000));
    assert.equal(r.rendering.idleBrightness, undefined, 'basic brightness never changes the expressive composition');
    r.finish();
    assert.equal(c.plan.responseType, 'idle');
    assert.equal(c.plan.transitionMs, 2000);
    assert.deepEqual(r.rendering.idleColor, BASE_LIGHT_COLORS.warm_white);
    assert.equal(r.rendering.idleBrightness, .5);
    assert.equal(c.lightOn, true);
  }
});

test('direct farewells close once and become dark without clearing the chosen baseline', async () => {
  for (const text of ['拜拜','我要走了','我要离开了','滚吧','关灯']) {
    const { controller:c, renderer:r } = session();
    c.controlLamp({ color:'pink', brightness:.4 });
    await c.submit(text);
    assert.equal(c.plan.responseType, 'farewell', text);
    assert.equal(c.poweringOff, true);
    r.finish();
    assert.equal(c.lightOn, false);
    assert.ok(r.frame().every(channel => channel === 0));
    assert.deepEqual(c.baseLight, { color:'pink', brightness:.4 });
    c.wake({ greet:false });
    assert.equal(c.lightOn, true);
    assert.deepEqual(r.rendering.idleColor, BASE_LIGHT_COLORS.pink);
    assert.equal(r.rendering.idleBrightness, .4);
    assert.ok(r.frame().some(channel => channel > 0));
  }
});

test('a wake during B05 invalidates the old closure, and a pending AI cannot relight after off', async () => {
  let resolve, aborted;
  const { controller:c, renderer:r } = session((_, signal) => {
    aborted = signal;
    return new Promise(done => { resolve = done; });
  });
  c.setMode('ai');
  const old = c.submit('今天很难受');
  r.finish();
  await c.submit('关灯');
  assert.equal(aborted.aborted, true);
  r.finish();
  resolve({ plan:createScenePlan('celebrate'), source:'ai' });
  await old;
  assert.equal(c.lightOn, false);
  assert.ok(r.frame().every(channel => channel === 0));
  c.wake({ greet:false });
  await c.submit('拜拜');
  const closure = c.plan;
  c.wake({ greet:false });
  c.complete(closure);
  assert.equal(c.lightOn, true);
  assert.equal(c.plan.responseType, 'idle');
  assert.ok(r.frame().every(channel => channel === 255));
});

test('quoted and negated closing phrases do not turn a basic lamp off', async () => {
  for (const text of ['不要关灯','不要拜拜','不是再见','昨天我说拜拜','如果我说拜拜','他对我说滚吧','朋友说“关灯”']) {
    const { controller:c, renderer:r } = session();
    await c.submit(text);
    assert.notEqual(c.plan.responseType, 'farewell', text);
    r.finish();
    assert.notEqual(c.plan.responseType, 'farewell', text);
    assert.equal(c.lightOn, true, text);
  }
});

class Clock {
  time = 0; next = 0; jobs = new Map();
  setTimeout = (fn, delay) => { const id = ++this.next; this.jobs.set(id, {fn, at:this.time + delay}); return id; };
  clearTimeout = id => this.jobs.delete(id);
  tick(ms) {
    const end = this.time + ms;
    for (let count = 0; count < 1000; count++) {
      const next = [...this.jobs].filter(([,job]) => job.at <= end).sort((a,b) => a[1].at-b[1].at)[0];
      if (!next) { this.time = end; return; }
      this.time = next[1].at; this.jobs.delete(next[0]); next[1].fn();
    }
    throw new Error('Voice timers did not settle');
  }
}
const flush = async () => { for (let n = 0; n < 20; n++) await Promise.resolve(); };
const result = text => ({resultIndex:0, results:[Object.assign([{transcript:text}], {isFinal:true})]});

test('closing speech keeps voice enabled and repeated Hi / Hi Dino wakes restore the saved basic lamp', async () => {
  const { controller:c, renderer:r } = session();
  c.controlLamp({ color:'warm_white', brightness:.6 });
  const clock = new Clock(), recognizers = [];
  const meter = {active:false, supported:true, stops:0,
    async start() { this.active = true; return true; }, stop() { this.active = false; this.stops++; }};
  let previous = 'off';
  const voice = new DinoVoice({ meter, timers:clock, now:() => clock.time,
    recognitionFactory:() => {
      const recognition = {start(){this.onstart?.();},stop(){},abort(){this.onend?.();}};
      recognizers.push(recognition); return recognition;
    },
    onState:state => {
      if (state.phase === 'listening' && previous !== 'listening') c.wake({greet:false});
      previous = state.phase;
    },
    onSubmit:text => c.submit(text, {fromVoice:true})
  });
  try {
    await voice.enable({language:'en-US'});
    let previousWake = '';
    for (const wake of ['Hi','Hi Dino','Hi']) {
      const segments = previousWake ? [previousWake, 'turn off the light'] : ['turn off the light'];
      recognizers.at(-1).onresult({resultIndex:segments.length-1,
        results:segments.map(text => Object.assign([{transcript:text}], {isFinal:true}))});
      voice.stopTurn({send:true}); recognizers.at(-1).onend(); await flush();
      assert.equal(c.plan.responseType, 'farewell');
      r.finish();
      assert.equal(c.lightOn, false);
      assert.equal(voice.enabled, true);
      assert.equal(voice.state.phase, 'standby');
      assert.equal(meter.stops, 0);
      recognizers.at(-1).onresult(result(wake));
      assert.equal(voice.state.phase, 'listening');
      assert.equal(voice.state.transcript, '');
      assert.equal(c.lightOn, true);
      assert.equal(r.rendering.idleBrightness, .6);
      assert.deepEqual(r.rendering.idleColor, BASE_LIGHT_COLORS.warm_white);
      previousWake = wake;
    }
  } finally { voice.destroy(); }
});
