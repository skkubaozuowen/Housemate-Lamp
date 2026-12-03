import test from 'node:test';
import assert from 'node:assert/strict';
import {BASE_LIGHT_COLORS,DEFAULT_BASE_LIGHT,normalizeBaseLight,parseLampControl,AI_LAMP_CONTROL_SCHEMA,decodeLampControl,validateLampControl} from '../public/lib/lamp-controls.js';

const nullableControl = overrides => ({power:null,color:null,brightness:null,brightnessDelta:null,...overrides});

test('AI control schema exposes exactly four nullable fields with bounded values',()=>{
  assert.equal(AI_LAMP_CONTROL_SCHEMA.type,'object');
  assert.equal(AI_LAMP_CONTROL_SCHEMA.additionalProperties,false);
  assert.deepEqual(AI_LAMP_CONTROL_SCHEMA.required,['power','color','brightness','brightnessDelta']);
  assert.deepEqual(Object.keys(AI_LAMP_CONTROL_SCHEMA.properties),AI_LAMP_CONTROL_SCHEMA.required);
  assert.deepEqual(AI_LAMP_CONTROL_SCHEMA.properties.color.enum,[...Object.keys(BASE_LIGHT_COLORS),'next',null]);
  assert.deepEqual(AI_LAMP_CONTROL_SCHEMA.properties.power.enum,['on','off',null]);
  assert.deepEqual(AI_LAMP_CONTROL_SCHEMA.properties.brightness,{type:['number','null'],minimum:.1,maximum:1});
  assert.deepEqual(AI_LAMP_CONTROL_SCHEMA.properties.brightnessDelta,{type:['number','null'],minimum:-.5,maximum:.5});
});

test('nullable AI controls decode to detached compact commands without changing the grammar',()=>{
  for(const power of ['on','off'])assert.deepEqual(decodeLampControl(nullableControl({power})),{power});
  for(const color of [...Object.keys(BASE_LIGHT_COLORS),'next'])assert.deepEqual(decodeLampControl(nullableControl({color})),{color});
  for(const brightness of [.1,.5,1])assert.deepEqual(decodeLampControl(nullableControl({brightness})),{brightness});
  for(const brightnessDelta of [-.5,-.1,.1,.5])assert.deepEqual(decodeLampControl(nullableControl({brightnessDelta})),{brightnessDelta});
  const raw=nullableControl({power:'on',color:'warm_white',brightness:.4});
  const decoded=decodeLampControl(raw);
  assert.deepEqual(decoded,{power:'on',color:'warm_white',brightness:.4});
  decoded.color='pink';assert.equal(raw.color,'warm_white');
  assert.deepEqual(decodeLampControl(nullableControl({color:'blue',brightnessDelta:0})),{color:'blue',brightnessDelta:0});
  assert.equal(parseLampControl('灯光暖色一点'),null,'AI intent support does not add phrase-specific parser rules');
});

test('AI controls reject malformed, unknown, nonfinite, out-of-range and no-op outputs',()=>{
  const invalid=[null,[],{},'off',nullableControl(),nullableControl({brightnessDelta:0}),
    {power:'off'}, {...nullableControl({power:'off'}),script:'alert(1)'},
    {...nullableControl({power:'off'}),motionPrimitive:'expand'},
    nullableControl({power:'OFF'}),nullableControl({color:'named_blue'}),nullableControl({color:'__proto__'}),
    nullableControl({brightness:'0.5'}),nullableControl({brightness:NaN}),nullableControl({brightness:Infinity}),
    nullableControl({brightness:.099}),nullableControl({brightness:1.001}),
    nullableControl({brightnessDelta:-.501}),nullableControl({brightnessDelta:.501}),
    nullableControl({brightnessDelta:-Infinity}),nullableControl({brightnessDelta:NaN}),
    nullableControl({brightness:.5,brightnessDelta:.1}),nullableControl({brightness:.5,brightnessDelta:0}),
    nullableControl({color:undefined}),JSON.parse('{"power":"off","color":null,"brightness":null,"brightnessDelta":null,"__proto__":{}}')];
  for(const raw of invalid)assert.equal(decodeLampControl(raw),null,JSON.stringify(raw));
  const missing=nullableControl({power:'off'});delete missing.color;
  assert.equal(decodeLampControl(missing),null);
});

test('compact control validation requires an operation and never accepts nullable or injected fields',()=>{
  for(const control of [{power:'off'},{color:'warm_white'},{color:'next',brightnessDelta:-.5},{power:'on',brightness:1}])assert.equal(validateLampControl(control),true,JSON.stringify(control));
  for(const control of [null,[],{},nullableControl({power:'off'}),{power:null},{brightnessDelta:0},
    {color:'blue',brightness:.5,brightnessDelta:.1},{brightness:0},{brightnessDelta:1},
    {brightnessDelta:Infinity},{brightness:.5,script:'alert(1)'},{color:'blue',durationMs:10000},
    {power:true},{color:'constructor'},{brightness:'0.5'},JSON.parse('{"power":"off","__proto__":{}}')])assert.equal(validateLampControl(control),false,JSON.stringify(control));
});

test('basic-light normalization is bounded, fresh and independent of expressive palettes',()=>{
  assert.deepEqual(normalizeBaseLight(null),DEFAULT_BASE_LIGHT);
  assert.deepEqual(normalizeBaseLight({color:'warm_white',brightness:.35,seed:24}),{color:'warm_white',brightness:.35});
  assert.deepEqual(normalizeBaseLight({color:'toString',brightness:Infinity}),DEFAULT_BASE_LIGHT);
  assert.deepEqual(normalizeBaseLight({color:'blue',brightness:0}),{color:'blue',brightness:.1});
  assert.deepEqual(normalizeBaseLight({color:'blue',brightness:9}),{color:'blue',brightness:1});
  assert.deepEqual(normalizeBaseLight({color:'blue',brightness:'0.4'}),{color:'blue',brightness:1});
  const copy=normalizeBaseLight();copy.color='pink';assert.equal(DEFAULT_BASE_LIGHT.color,'white');
  assert.equal(Object.keys(BASE_LIGHT_COLORS).length,10);
  assert.ok(Object.values(BASE_LIGHT_COLORS).every(rgb=>Object.isFrozen(rgb)&&rgb.length===3&&rgb.every(value=>Number.isInteger(value)&&value>=0&&value<=255)));
});

test('white temperatures and each named hue accept direct Chinese, English and Korean commands',()=>{
  const examples={
    white:['换成白光','white','하얀색으로 바꿔줘'],
    warm_white:['暖光','我想要暖白光','use warm white','전구색으로 바꿔줘'],
    cool_white:['换成冷白光','cool white','주광색으로 바꿔줘'],
    blue:['想要蓝色','set the light to blue','파란색으로 바꿔줘'],
    pink:['改成粉色','use pink','분홍색으로 바꿔줘'],
    purple:['紫色','make it purple','보라색으로 바꿔줘'],
    green:['给我绿色','I want green','초록색으로 바꿔줘'],
    orange:['换成橙色','change to orange','주황색으로 바꿔줘'],
    red:['用红色','give me red','빨간색으로 바꿔줘'],
    yellow:['想要黄色','I would like yellow','노란색으로 바꿔줘']
  };
  for(const [color,texts]of Object.entries(examples))for(const text of texts)assert.deepEqual(parseLampControl(text),{color},text);
  assert.deepEqual(parseLampControl('Dino，帮我换成蓝色吧！'),{color:'blue'});
  assert.deepEqual(parseLampControl('Please use “blue”.'),{color:'blue'});
});

test('another-color synonyms and positive replacements survive a negative color clause',()=>{
  for(const text of ['换个颜色','换其他颜色','换别的颜色','换成其他颜色','换成别的颜色','change the color','another colour','다른 색으로 바꿔줘'])assert.deepEqual(parseLampControl(text),{color:'next'},text);
  for(const text of ['不要蓝色，改成粉色','不要蓝色改成粉色','Don’t use blue, use pink','파란색 말고 분홍색으로 바꿔줘'])assert.deepEqual(parseLampControl(text),{color:'pink'},text);
  for(const text of ['不要蓝色','不要改成粉色','我不想换颜色','不要换其他颜色'])assert.equal(parseLampControl(text),null,text);
});

test('brightness has relative steps and bounded absolute percentages in all three languages',()=>{
  for(const text of ['亮一点','再亮一点','太暗了','brighter','make it brighter','too dark','더 밝게 해줘'])assert.deepEqual(parseLampControl(text),{brightnessDelta:.1},text);
  for(const text of ['暗一点','稍微暗一些','太亮了','dimmer','make it darker','too bright','조금 어둡게 해줘'])assert.deepEqual(parseLampControl(text),{brightnessDelta:-.1},text);
  for(const text of ['亮度50%','把亮度调到50%','亮度调到百分之五十','set brightness to 50 percent','밝기 50%로 해줘'])assert.deepEqual(parseLampControl(text),{brightness:.5},text);
  assert.deepEqual(parseLampControl('亮度0%'),{brightness:.1});
  assert.deepEqual(parseLampControl('亮度120%'),{brightness:1});
  assert.deepEqual(parseLampControl('亮度42.5%'),{brightness:.425});
  assert.deepEqual(parseLampControl('刚才太暗了，现在亮一点'),{brightnessDelta:.1});
  assert.deepEqual(parseLampControl('亮度50%，暗一点'),{brightnessDelta:-.1});
  assert.deepEqual(parseLampControl('暗一点，亮度50%'),{brightness:.5});
});

test('direct departure, farewell and power-off have priority over other basic controls',()=>{
  for(const text of ['拜拜','我要走了','我要离开了','滚吧','关灯','请把灯关掉吧','晚安','晚安迪诺','turn off the light','switch the lamp off','bye','Good night','goodbye','see you','Bye Dino','I’m leaving','go away','불 꺼줘','나 갈게','잘 자','안녕히','안녕히 계세요'])assert.deepEqual(parseLampControl(text),{power:'off'},text);
  assert.deepEqual(parseLampControl('想要蓝色，亮度50%，关灯'),{power:'off'});
  assert.deepEqual(parseLampControl('关灯，开灯'),{power:'off'});
  for(const text of ['开灯','打开灯','turn the light on','switch on the lamp','불 켜줘'])assert.deepEqual(parseLampControl(text),{power:'on'},text);
  assert.deepEqual(parseLampControl('开灯，换成暖白光，暗一点'),{power:'on',color:'warm_white',brightnessDelta:-.1});
});

test('narration, quotation, hypothetical commands and negation never operate the lamp',()=>{
  const texts=[
    '朋友说“关灯”','他说拜拜','我听到他说关灯','我说关灯是什么意思','“turn off the light”',"'turn off the light'",
    'My friend said turn off the light','She wants blue','친구가 불 꺼줘라고 했어',
    '如果我说拜拜','假如我要离开了','For example, turn off the light','만약 불 꺼줘',
    '昨天我说拜拜','昨天我想要蓝色','昨天我说，关灯','I wanted blue','Yesterday turn off the light','Yesterday, turn off the light','어제 불 꺼줘',
    '不要拜拜','不是再见','别关灯','不要离开','我不想离开','Don’t turn off the lamp','불 끄지 마',
    '不要亮一点','不要改成粉色','I do not want blue','파란색으로 바꾸지 마',
    '蓝色的天空很好看','我买了蓝色衣服','I feel blue','I bought a red jacket',
    '太亮了所以我不想开灯','亮一点是什么意思','灯光为什么是蓝色','再见是什么意思','今天很开心','慢一点'
  ];
  for(const text of texts)assert.equal(parseLampControl(text),null,text);
  assert.deepEqual(parseLampControl('朋友说“关灯”，我想要蓝色'),{color:'blue'});
  assert.deepEqual(parseLampControl('昨天我想要蓝色，现在换成粉色'),{color:'pink'});
});
