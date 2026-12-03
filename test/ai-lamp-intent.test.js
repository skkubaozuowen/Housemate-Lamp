import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from '../server.js';
import { AI_RESPONSE_SCHEMA, PLAN_INSTRUCTIONS, extractPlan, requestPlan } from '../response-api.js';
import { createPlan } from '../public/lib/catalog.js';
import { AI_LAMP_CONTROL_SCHEMA, parseLampControl } from '../public/lib/lamp-controls.js';
import { PLAN_SCHEMA, createScenePlan, normalizePreferences, planLocal, validatePlan } from '../public/lib/planner.js';

const completed = value => ({ status:'completed', output:[{ type:'message', content:[{ type:'output_text', text:JSON.stringify(value) }] }] });
const rawControl = overrides => ({ power:null, color:null, brightness:null, brightnessDelta:null, ...overrides });
const controlEnvelope = overrides => ({ ...createPlan('clarify'), intent:'lamp_control', lampControl:rawControl(overrides) });
const respondEnvelope = plan => ({ ...plan, intent:'respond', lampControl:null });
async function remote(output, { text='这灯有点刺眼，柔和一点', context={}, history=[], local=planLocal(text,context) } = {}) {
  const requests=[];
  const result=await requestPlan({ key:'mock-key', model:'mock-model', text, context, history, local,
    signal:new AbortController().signal,
    fetchImpl:async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return { ok:true, json:async () => completed(output) };
    }
  });
  return {result,requests};
}

test('AI intent uses a strict flat exchange schema without adding fields to renderer plans', () => {
  assert.equal(AI_RESPONSE_SCHEMA.additionalProperties,false);
  assert.deepEqual(new Set(AI_RESPONSE_SCHEMA.required),new Set([...PLAN_SCHEMA.required,'intent','lampControl']));
  for (const name of PLAN_SCHEMA.required) assert.equal(AI_RESPONSE_SCHEMA.properties[name],PLAN_SCHEMA.properties[name],name);
  assert.deepEqual(AI_RESPONSE_SCHEMA.properties.intent.enum,['respond','lamp_control']);
  assert.deepEqual(AI_RESPONSE_SCHEMA.properties.lampControl.anyOf,[AI_LAMP_CONTROL_SCHEMA,{type:'null'}]);
  assert.equal(Object.hasOwn(PLAN_SCHEMA.properties,'intent'),false);
  assert.equal(Object.hasOwn(PLAN_SCHEMA.properties,'lampControl'),false);
  assert.ok(['intensity','mixedMode','feelingTertiary','composition'].every(key => AI_RESPONSE_SCHEMA.required.includes(key)));
  assert.match(PLAN_INSTRUCTIONS,/not a whitelist/);
  assert.match(PLAN_INSTRUCTIONS,/quoted, past, hypothetical or negated action/);
  assert.match(PLAN_INSTRUCTIONS,/Emotional warmth/);
});

test('validated natural-operation mock decisions use one request and produce compact actions, never the clarify placeholder', async () => {
  const cases=[
    ['灯光暖色一点',{color:'warm_white'}],
    ['换黄色',{color:'yellow'}],
    ['这灯有点刺眼，柔和一点',{brightnessDelta:-.2}],
    ['Could this light feel a little warmer?',{color:'warm_white'}],
    ['이 조명 좀 눈부신데 부드럽게 해 줄래?',{brightnessDelta:-.15}],
    ['我想先离开房间了，帮我把这盏灯熄掉吧',{power:'off'}],
    ['换一种看起来更舒服的颜色，亮度放到一半',{color:'next',brightness:.5}],
    ['Could you bring this lamp back?',{power:'on'}]
  ];
  const context={baseLight:{color:'blue',brightness:.6},lightOn:false};
  const history=[{role:'user',content:'刚才的蓝色灯光有些亮'}];
  for (const [text,action] of cases) {
    const {result,requests}=await remote(controlEnvelope(action),{text,context,history});
    assert.equal(requests.length,1,text);
    assert.deepEqual(result.lampControl,action,text);
    assert.equal(result.plan.responseType,'idle',text);
    assert.ok(validatePlan(result.plan),text);
    assert.equal(Object.hasOwn(result.plan,'intent'),false);
    assert.equal(Object.hasOwn(result.plan,'lampControl'),false);
    assert.deepEqual(requests[0].text.format.schema,AI_RESPONSE_SCHEMA);
    assert.equal(requests[0].store,false);
    assert.deepEqual(requests[0].input[0],history[0]);
    const current=JSON.parse(requests[0].input.at(-1).content);
    assert.equal(current.currentUserText,text);
    assert.deepEqual(current.session,context);
  }
});

test('legacy priority repair can reach intent interpretation, while respond preserves the original feedback', async () => {
  const text='我想换一种温暖些的灯光';
  assert.equal(parseLampControl(text),null,'this natural request is not a literal command shortcut');
  const local=planLocal(text);
  assert.equal(local.priority,true);
  assert.equal(local.plan.responseType,'repair');
  const control=await remote(controlEnvelope({color:'warm_white'}),{text,local});
  assert.equal(control.requests.length,1);
  assert.deepEqual(control.result.lampControl,{color:'warm_white'});
  for (const output of [respondEnvelope(createPlan('clarify')),createPlan('clarify')]) {
    const feedback=await remote(output,{text:'慢一点',local:planLocal('慢一点')});
    assert.equal(feedback.requests.length,1);
    assert.deepEqual(feedback.result.plan,planLocal('慢一点').plan);
    assert.equal(Object.hasOwn(feedback.result,'lampControl'),false);
  }
});

test('respond envelope preserves all eleven expressive branches, intensity and preferences exactly as legacy output', async () => {
  const expressions=[
    ['celebrate','default'],['celebrate','quiet'],['setback','default'],['setback','renew'],
    ['rest','default'],['rest','fulfilled'],['upcoming','default'],
    ['mixed','bittersweet',{mixedMode:'open'}],
    ['mixed','bittersweet',{mixedMode:'paired',feelingPrimary:'calm',feelingSecondary:'hope'}],
    ['mixed','bittersweet',{mixedMode:'layered',feelingPrimary:'joy',feelingSecondary:'sadness',feelingTertiary:'hope'}],
    ['everyday','default']
  ];
  for (const [type,expression,feelings={}] of expressions) {
    const proposed=createScenePlan(type,expression,{seed:1827,intensity:.85,...feelings});
    const preferences=normalizePreferences({avoidedColors:['blue'],speedScale:.7,amplitudeScale:.8});
    const options={text:'这是我想分享的经历',context:{preferences},local:{plan:proposed,preferences,understood:true,priority:false}};
    const legacy=await remote(proposed,options);
    const envelope=await remote(respondEnvelope(proposed),options);
    assert.deepEqual(envelope.result,legacy.result,`${type}/${expression}/${proposed.mixedMode}`);
    assert.equal(Object.hasOwn(envelope.result,'lampControl'),false);
    assert.ok(validatePlan(envelope.result.plan));
  }
});

test('sharing, quotation and hypothetical mock responses cannot accidentally supply a basic operation', async () => {
  for (const text of [
    '我今天很难过，只想被温暖地陪着',
    '朋友说“把灯换成黄色”，我只是转述',
    '昨天我想关灯，今天只是想聊一会儿',
    'If I asked for yellow light tomorrow, what would happen?',
    '조명을 끄라는 뜻이 아니라 오늘 기분이 어두웠어'
  ]) {
    const {result,requests}=await remote(respondEnvelope(createScenePlan('setback')),{text});
    assert.equal(requests.length,1,text);
    assert.equal(Object.hasOwn(result,'lampControl'),false,text);
  }
});

test('malformed intent envelopes fail closed despite valid plan fields underneath', async () => {
  const valid=controlEnvelope({color:'yellow'});
  const noIntent={...valid}; delete noIntent.intent;
  const noControl={...valid}; delete noControl.lampControl;
  const missingActionKey={...valid.lampControl}; delete missingActionKey.power;
  const malformed=[
    noIntent,noControl,{...valid,intent:'other'},
    {...valid,intent:'respond'},
    {...valid,lampControl:null},
    {...valid,lampControl:rawControl()},
    {...valid,lampControl:rawControl({brightnessDelta:0})},
    {...valid,lampControl:missingActionKey},
    {...valid,lampControl:{...valid.lampControl,arbitrary:1}},
    {...valid,lampControl:rawControl({color:'chartreuse'})},
    {...valid,lampControl:rawControl({power:'toggle'})},
    {...valid,lampControl:rawControl({brightness:1.01})},
    {...valid,lampControl:rawControl({brightness:.09})},
    {...valid,lampControl:rawControl({brightness:'0.5'})},
    {...valid,lampControl:rawControl({brightnessDelta:-.51})},
    {...valid,lampControl:rawControl({brightness:.5,brightnessDelta:.1})},
    {...valid,lampControl:rawControl({brightness:.5,brightnessDelta:0})},
    {...valid,unrecognized:true},
    {...valid,composition:{}},
    {...respondEnvelope(createScenePlan('setback')),intent:'lamp_control',lampControl:valid.lampControl}
  ];
  for (const output of malformed) {
    const {result,requests}=await remote(output);
    assert.equal(requests.length,1);
    assert.deepEqual(result,{reason:'invalid_output'},JSON.stringify(output.lampControl));
  }
});

test('the exported legacy extractor remains a strict renderer-plan reader', () => {
  const plan=createScenePlan('setback');
  assert.deepEqual(extractPlan(completed(plan)),plan);
  assert.equal(extractPlan(completed(respondEnvelope(plan))),null);
  assert.equal(extractPlan(completed(controlEnvelope({power:'off'}))),null);
  assert.equal(extractPlan({status:'incomplete',output:[]}),null);
});

test('explicit boundaries and greeting still bypass upstream intent calls', async () => {
  for (const text of ['让我一个人待着','停止','你好','关灯']) {
    const local=planLocal(text);
    const {result,requests}=await remote(controlEnvelope({color:'yellow'}),{text,local});
    assert.equal(requests.length,0,text);
    assert.deepEqual(result,{plan:local.plan},text);
  }
});

test('server forwards validated actions and normalized base-light context; invalid actions stay retryable', async t => {
  let output=controlEnvelope({color:'yellow',brightnessDelta:-.2});
  const requests=[];
  const server=createServer({keyProvider:async () => 'mock-key',lampBridge:{shutdown:async () => {}},
    fetchImpl:async (_url,options) => {requests.push(JSON.parse(options.body));return {ok:true,json:async () => completed(output)};}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => new Promise(resolve => {server.closeAllConnections();server.close(resolve);}));
  const origin=`http://127.0.0.1:${server.address().port}`;
  const post=async () => (await fetch(`${origin}/api/plan`,{method:'POST',headers:{'Content-Type':'application/json',Origin:origin},
    body:JSON.stringify({text:'这盏灯有点刺眼，颜色也换得温暖一些',mode:'ai',history:[{role:'user',content:'刚才我把灯开着了'}],
      context:{baseLight:{color:'blue',brightness:.6,unrecognized:true},lightOn:false}})})).json();
  const valid=await post();
  assert.equal(requests.length,1);
  assert.deepEqual(valid.lampControl,{color:'yellow',brightnessDelta:-.2});
  assert.equal(valid.mode,'ai'); assert.equal(valid.source,'ai');
  assert.equal(valid.plan.responseType,'idle');
  const current=JSON.parse(requests[0].input.at(-1).content);
  assert.deepEqual(current.session.baseLight,{color:'blue',brightness:.6});
  assert.equal(current.session.lightOn,false);
  assert.deepEqual(requests[0].input[0],{role:'user',content:'刚才我把灯开着了'});
  output={...controlEnvelope({brightness:.5}),lampControl:rawControl({brightness:.5,brightnessDelta:.1})};
  const invalid=await post();
  assert.equal(requests.length,2,'one request per turn, without hidden action retries');
  assert.equal(invalid.mode,'demo'); assert.equal(invalid.source,'demo');
  assert.equal(invalid.reason,'invalid_output'); assert.equal(invalid.retryable,true);
  assert.equal(Object.hasOwn(invalid,'lampControl'),false);
  assert.ok(validatePlan(invalid.plan));
});

test('an AI basic-light operation returns incoming preferences without committing a provisional motion repair', async t => {
  const text='灯光太激烈了，柔和一些';
  const preferences=normalizePreferences({avoidedColors:['red'],rejectedPalettes:['coral_clay'],
    lockedPalette:{paletteFamily:'named_purple',paletteVariant:'balanced',colorCount:3},speedScale:.8,amplitudeScale:.9});
  const context={preferences,baseLight:{color:'white',brightness:.6},lightOn:true};
  assert.equal(parseLampControl(text),null,'the complete request needs AI intent interpretation');
  const provisional=planLocal(text,context);
  assert.equal(provisional.plan.responseType,'repair');
  assert.ok(provisional.preferences.speedScale<preferences.speedScale);
  assert.ok(provisional.preferences.amplitudeScale<preferences.amplitudeScale);
  let upstreamCalls=0;
  const server=createServer({keyProvider:async () => 'mock-key',lampBridge:{shutdown:async () => {}},
    fetchImpl:async () => {upstreamCalls++;return {ok:true,json:async () => completed(controlEnvelope({brightnessDelta:-.1}))};}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => new Promise(resolve => {server.closeAllConnections();server.close(resolve);}));
  const origin=`http://127.0.0.1:${server.address().port}`;
  const response=await fetch(`${origin}/api/plan`,{method:'POST',headers:{'Content-Type':'application/json',Origin:origin},
    body:JSON.stringify({text,mode:'ai',context})});
  assert.equal(response.status,200);
  const result=await response.json();
  assert.equal(upstreamCalls,1);
  assert.equal(result.source,'ai');assert.equal(result.mode,'ai');
  assert.deepEqual(result.lampControl,{brightnessDelta:-.1});
  assert.equal(result.plan.responseType,'idle');
  assert.deepEqual(result.preferences,preferences,'a basic-brightness operation must not persist unchosen changes to later scene movement');
});
