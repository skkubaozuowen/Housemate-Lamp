import test from 'node:test';
import assert from 'node:assert/strict';
import {createPlan,SCENE_RESPONSE_TYPES,VISIBLE_RESPONSE_TYPES} from '../public/lib/catalog.js';
import {createScenePlan} from '../public/lib/planner.js';
import {LightRenderer,renderFrame,renderVoiceFrame} from '../public/lib/renderer.js';

const uniform=(frame,rgb)=>frame.every((value,index)=>value===rgb[index%3]);
const mean=frame=>frame.reduce((sum,value)=>sum+value,0)/frame.length;
const maxDelta=(left,right)=>Math.max(...left.map((value,index)=>Math.abs(value-right[index])));

function browserHarness() {
  const originals=Object.fromEntries(['window','document','requestAnimationFrame','cancelAnimationFrame','ResizeObserver'].map(key=>[key,globalThis[key]]));
  const queue=new Map();let next=0;
  const canvas=()=>({width:0,height:0,getBoundingClientRect:()=>({width:600,height:600}),getContext:()=>({
    createImageData:(w,h)=>({data:new Uint8ClampedArray(w*h*4)}),putImageData(){},fillRect(){},drawImage(){},beginPath(){},moveTo(){},lineTo(){},stroke(){}
  })});
  globalThis.document={hidden:false,createElement:canvas,addEventListener(){},removeEventListener(){}};
  globalThis.window={devicePixelRatio:1,addEventListener(){},removeEventListener(){}};
  globalThis.ResizeObserver=class{observe(){}disconnect(){}};
  globalThis.requestAnimationFrame=fn=>{const id=++next;queue.set(id,fn);return id;};
  globalThis.cancelAnimationFrame=id=>queue.delete(id);
  return {canvas,queue,tick(at){const pending=[...queue.values()];queue.clear();for(const fn of pending)fn(at);},
    restore(){for(const[key,value]of Object.entries(originals))if(value===undefined)delete globalThis[key];else globalThis[key]=value;}};
}

test('base light uses explicit color and brightness, with white as the palette-independent default',()=>{
  const idle=createPlan('idle',{paletteFamily:'named_blue',seed:74});
  for(const at of [0,1000,60000])for(const reducedMotion of [false,true]) {
    assert.ok(uniform(renderFrame(idle,at,{colors:[[0,25,200]],avoidedColors:['orange'],reducedMotion}),[255,255,255]));
    assert.ok(uniform(renderFrame(idle,at,{idleColor:[255,200,140],idleBrightness:.6,colors:[[0,25,200]],avoidedColors:['orange'],reducedMotion}),[153,120,84]));
    assert.ok(uniform(renderFrame(idle,at,{idleColor:[255,200,140],idleBrightness:0,reducedMotion}),[0,0,0]));
  }
  assert.ok(uniform(renderFrame(idle,0,{idleColor:[300,-20,100],idleBrightness:2}),[255,0,100]));
  assert.ok(uniform(renderFrame(idle,0,{idleColor:[255,200,140],idleBrightness:-1}),[0,0,0]));
  assert.ok(uniform(renderFrame(idle,0,{idleColor:[NaN,Infinity,255],idleBrightness:NaN}),[255,255,255]));
});

test('base settings never recolor or dim any B/S expression, custom primitive or non-hold idle',()=>{
  const plans=VISIBLE_RESPONSE_TYPES.map(type=>createPlan(type,{seed:4589}));
  plans.push(createScenePlan('celebrate','quiet',{seed:4589}),createScenePlan('setback','renew',{seed:4589}),
    createScenePlan('rest','fulfilled',{seed:4589}),createScenePlan('mixed','bittersweet',{mixedMode:'open',seed:4589}),
    createPlan('rest',{motionPrimitive:'hold',seed:4589}),createPlan('idle',{motionPrimitive:'slow_drift',seed:4589}));
  for(const plan of plans)for(const at of [0,plan.durationMs*.5,plan.durationMs])for(const reducedMotion of [false,true]) {
    const baseline=renderFrame(plan,at,{reducedMotion});
    for(const idleBrightness of [0,.2,1])assert.deepEqual(
      renderFrame(plan,at,{reducedMotion,idleColor:[255,150,80],idleBrightness}),baseline,`${plan.responseType}/${plan.expression} at ${at}`);
  }
});

test('each S response returns continuously to the selected base color without an intermediate blackout',()=>{
  const browser=browserHarness();
  try {
    for(const type of SCENE_RESPONSE_TYPES) {
      const output=[],renderer=new LightRenderer(browser.canvas(),{onFrame:frame=>output.push(frame.slice())});
      const scene=createScenePlan(type,'default',{seed:4589,transitionMs:0});
      renderer.setPlan(scene);browser.tick(0);browser.tick(scene.durationMs);
      const end=renderer.frame.slice(),target=[204,160,112];
      renderer.setPlan(createPlan('idle',{transitionMs:2000}),{idleColor:[255,200,140],idleBrightness:.8});
      assert.deepEqual(renderer.frame,end,'return begins from the actual visible scene');
      browser.tick(scene.durationMs);let prior=renderer.frame.slice();
      for(let step=1;step<=120;step++) {
        browser.tick(scene.durationMs+step*1000/60);
        assert.ok(maxDelta(prior,renderer.frame)<=12,`${type} has no abrupt frame jump`);
        assert.ok(mean(renderer.frame)>=Math.min(mean(end),mean(target))-4,`${type} never dips below the chosen resting level`);
        assert.ok(browser.queue.size<=1,'one transition owns at most one RAF');
        prior=renderer.frame.slice();
      }
      browser.tick(scene.durationMs+2001);
      assert.ok(uniform(renderer.frame,target));assert.deepEqual(output.at(-1),renderer.frame,'physical RGB and preview finish at the same base color');
      assert.equal(browser.queue.size,0);renderer.destroy();
    }
  } finally {browser.restore();}
});

test('farewell can fade smoothly to off over its short 450 ms return and remain off',()=>{
  const browser=browserHarness();
  try {
    const renderer=new LightRenderer(browser.canvas()),farewell=createPlan('farewell',{seed:45,transitionMs:0});
    renderer.setPlan(farewell);browser.tick(0);browser.tick(farewell.durationMs);
    const before=renderer.frame.slice();renderer.setPlan(createPlan('idle',{transitionMs:450}),{idleColor:[255,200,140],idleBrightness:0});
    assert.deepEqual(renderer.frame,before);browser.tick(farewell.durationMs);
    let previous=renderer.frame.slice();
    for(let step=1;step<=30;step++) {
      browser.tick(farewell.durationMs+step*15);
      assert.ok(renderer.frame.every((value,index)=>value<=previous[index]),'off is a single smooth fade, not a dark flash followed by light');
      assert.ok(maxDelta(previous,renderer.frame)<=13);previous=renderer.frame.slice();
    }
    assert.ok(uniform(renderer.frame,[0,0,0]));assert.equal(browser.queue.size,0);
    browser.tick(60000);assert.ok(uniform(renderer.frame,[0,0,0]));renderer.destroy();
  } finally {browser.restore();}
});

test('paused plans retain only the latest copied base settings and omitted settings restore default white',()=>{
  const browser=browserHarness();
  try {
    const renderer=new LightRenderer(browser.canvas());renderer.setPlan(createPlan('idle'),{idleColor:[255,200,140],idleBrightness:.8});
    renderer.setPaused(true);const frozen=renderer.frame.slice();
    renderer.setPlan(createPlan('idle'),{idleColor:[100,255,180],idleBrightness:.9});
    const latestColor=[250,200,150];renderer.setPlan(createPlan('idle'),{idleColor:latestColor,idleBrightness:.4});latestColor.fill(0);
    browser.tick(50000);assert.deepEqual(renderer.frame,frozen);assert.equal(browser.queue.size,0);
    renderer.setPaused(false);assert.deepEqual(renderer.frame,frozen);browser.tick(50001);browser.tick(50451);
    assert.ok(uniform(renderer.frame,[100,80,60]));assert.equal(browser.queue.size,0);
    renderer.setPlan(createPlan('idle'));browser.tick(50500);browser.tick(50950);
    assert.ok(uniform(renderer.frame,[255,255,255]));assert.equal(browser.queue.size,0);renderer.destroy();
  } finally {browser.restore();}
});

test('voice stays unchanged over a custom or off base and exits to the latest base settings',()=>{
  const browser=browserHarness();
  try {
    const renderer=new LightRenderer(browser.canvas());renderer.setPlan(createPlan('idle'),{idleBrightness:0});
    renderer.setVoiceInput({active:true,level:.5});browser.tick(0);browser.tick(500);
    assert.deepEqual(renderer.frame,renderVoiceFrame(.5,500));
    const listening=renderer.frame.slice();renderer.setPlan(createPlan('idle'),{idleColor:[250,200,150],idleBrightness:.4});
    assert.deepEqual(renderer.frame,listening,'base changes remain underneath the shared voice field');
    renderer.setVoiceInput({active:false});assert.deepEqual(renderer.frame,listening);browser.tick(510);browser.tick(750);
    assert.ok(uniform(renderer.frame,[100,80,60]));assert.equal(browser.queue.size,0);renderer.destroy();
  } finally {browser.restore();}
});

test('reduced motion applies selected base settings immediately, including a change queued during pause',()=>{
  const browser=browserHarness();
  try {
    const renderer=new LightRenderer(browser.canvas());renderer.setPlan(createScenePlan('rest','default',{seed:45}));
    browser.tick(0);browser.tick(4000);renderer.setPaused(true);const before=renderer.frame.slice();
    renderer.setPlan(createPlan('idle',{transitionMs:2000}),{idleColor:[255,200,150],idleBrightness:.2});renderer.setReducedMotion(true);
    assert.deepEqual(renderer.frame,before);assert.equal(browser.queue.size,0);renderer.setPaused(false);
    assert.ok(uniform(renderer.frame,[51,40,30]));assert.equal(browser.queue.size,0);renderer.destroy();
  } finally {browser.restore();}
});
