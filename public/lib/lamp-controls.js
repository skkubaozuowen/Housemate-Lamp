// Basic lamp settings are separate from a scene's expressive palette and motion.
export const BASE_LIGHT_COLORS = Object.freeze(Object.fromEntries(Object.entries({
  white:[255,255,255], warm_white:[255,214,164], cool_white:[210,235,255],
  blue:[143,188,235], pink:[237,157,200], purple:[183,154,232],
  green:[165,214,176], orange:[244,181,142], red:[238,153,153], yellow:[244,238,137]
}).map(([key,rgb]) => [key,Object.freeze(rgb)])));
export const DEFAULT_BASE_LIGHT = Object.freeze({color:'white',brightness:1});

const LAMP_CONTROL_FIELDS = Object.freeze(['power','color','brightness','brightnessDelta']);
const CONTROL_COLORS = Object.freeze([...Object.keys(BASE_LIGHT_COLORS),'next']);
// The model emits every nullable field; application code receives a compact,
// validated command. A null/no-op envelope must never consume a daily disclosure.
export const AI_LAMP_CONTROL_SCHEMA = {
  type:'object',additionalProperties:false,
  properties:{
    power:{type:['string','null'],enum:['on','off',null]},
    color:{type:['string','null'],enum:[...CONTROL_COLORS,null]},
    brightness:{type:['number','null'],minimum:.1,maximum:1},
    brightnessDelta:{type:['number','null'],minimum:-.5,maximum:.5}
  },
  required:[...LAMP_CONTROL_FIELDS]
};

/** Strict compact command validation: never coerce or clamp model output. */
export function validateLampControl(control) {
  if (!control || typeof control !== 'object' || Array.isArray(control)) return false;
  const keys = Object.keys(control);
  if (!keys.length || keys.some(key => !LAMP_CONTROL_FIELDS.includes(key))) return false;
  if (Object.hasOwn(control,'brightness') && Object.hasOwn(control,'brightnessDelta')) return false;
  const valid = keys.every(key => {
    const value = control[key];
    if (key === 'power') return value === 'on' || value === 'off';
    if (key === 'color') return CONTROL_COLORS.includes(value);
    return typeof value === 'number' && Number.isFinite(value)
      && (key === 'brightness' ? value >= .1 && value <= 1 : value >= -.5 && value <= .5);
  });
  return valid && (keys.some(key => key !== 'brightnessDelta') || control.brightnessDelta !== 0);
}

/** Decode the exact nullable API shape; malformed or empty output is rejected. */
export function decodeLampControl(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length !== LAMP_CONTROL_FIELDS.length || !LAMP_CONTROL_FIELDS.every(key => Object.hasOwn(raw,key))) return null;
  const control = Object.fromEntries(LAMP_CONTROL_FIELDS.filter(key => raw[key] !== null).map(key => [key,raw[key]]));
  return validateLampControl(control) ? control : null;
}

const clampBrightness = value => Math.max(.1,Math.min(1,value));
export function normalizeBaseLight(raw) {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {color:Object.hasOwn(BASE_LIGHT_COLORS,value.color) ? value.color : 'white',
    brightness:typeof value.brightness === 'number' && Number.isFinite(value.brightness) ? clampBrightness(value.brightness) : 1};
}

const colorLabels = {
  warm_white:'暖白(?:色|光)?|暖(?:色(?:的)?)?(?:灯光|光)|暖色|温暖的?(?:灯光|光)|warm(?: white)?(?: light)?|따뜻한\\s*(?:흰색|백색|빛|조명)|전구색|웜\\s*화이트',
  cool_white:'冷白(?:色|光)?|冷(?:色)?(?:灯光|光)|冷色|cool(?: white)?(?: light)?|차가운\\s*(?:흰색|백색|빛|조명)|주광색|쿨\\s*화이트',
  white:'白(?:色|光)?|white(?: light)?|하얀(?:색|빛)?|흰색|백색|주백색',
  blue:'[蓝藍](?:色|光)?|blue(?: light)?|파란(?:색|빛)?|파랑(?:색)?|청색|푸른\\s*빛',
  pink:'粉(?:红|紅)?(?:色|光)?|pink(?: light)?|분홍(?:색)?|핑크(?:색)?',
  purple:'紫(?:色|光)?|(?:purple|lavender)(?: light)?|보라(?:색)?|자주색',
  green:'[绿綠](?:色|光)?|green(?: light)?|초록(?:색)?|녹색|민트(?:색)?',
  orange:'橙(?:色|光)?|orange(?: light)?|주황(?:색)?',
  red:'[红紅](?:色|光)?|red(?: light)?|빨간(?:색|빛)?|빨강(?:색)?|적색',
  yellow:'[黄黃](?:色|光)?|yellow(?: light)?|노란(?:색|빛)?|노랑(?:색)?'
};
const exactColor = text => Object.entries(colorLabels).find(([,label]) => new RegExp(`^(?:${label})$`,'iu').test(text))?.[0];
const commandPatterns = Object.entries(colorLabels).map(([color,label]) => ({color,patterns:[
  new RegExp(`^(?:(?:把)?(?:灯|灯光|颜色|配色))?(?:我)?(?:想要?|要|希望用|换成|改成|变成|切换到|使用|用|给我)(?:一个|一些|一点)?(?:${label})(?:的)?(?:灯光|光线|颜色|配色|灯)?$`,'iu'),
  new RegExp(`^(?:i (?:want|need)|i['’]d like|i would like|give me|use|choose|(?:change|switch|set)(?: (?:the )?(?:lamp|light|colou?r|it))?(?: to)?|make(?: (?:the )?(?:lamp|light|it))?)(?: (?:a|some))? (?:${label})(?: lighting)?$`,'iu'),
  new RegExp(`^(?:(?:램프|조명|불|빛|색상|색)(?:을|를|은|는)?\\s*)?(?:${label})(?:으로|로)?\\s*(?:바꿔(?:\\s*줘|주세요)?|변경해(?:\\s*줘|주세요)?|해\\s*줘|해주세요|켜\\s*줘|켜주세요|보여\\s*줘|원해(?:요)?)$`,'iu')
]}));

// This is deliberately a small command grammar, not a second emotion classifier.
// Reported, hypothetical, past and negated clauses must not operate the lamp.
const descriptive = /如果|假如|假设|假設|比如|例如|举例|要是|倘若|昨天|昨晚|前天|以前|曾经|曾經|过去|過去|刚才|剛才|刚刚|剛剛|上周|去年|\b(?:if|imagine|suppose|yesterday|previously|used to|last (?:night|week|month|year)|for example|was|were|wanted)\b|만약|예를\s*들어|가령|어제|아까|예전|지난/iu;
const reported = /^(?:我(?:听|聽|看到|看见|看見|读到|讀到|说|說|转述|轉述|引用)|(?:我的?|我们(?:的)?)?(?:朋友|同事|同学|同學|室友|妈妈|媽媽|爸爸|家人|老师|老師|老板|老闆)|[他她](?:们|們)?|别人|有人|(?:(?:my|our|the|a)\s+)?(?:friend|colleague|roommate|mother|father|mom|dad|teacher|boss)\b|he\b|she\b|they\b|someone\b|i (?:heard|read|said|was told|am quoting)\b|(?:친구|동료|엄마|아빠|그녀|그가|그는|누군가)|내가\s*(?:말|들|읽))/iu;
const negated = /不要|[别別](?!的)|不想|不喜欢|不喜歡|不是|不用|不需要|不可以|不能|不许|\b(?:don['’]t|do not|not|never|no)\b|말고|하지\s*마|켜지\s*마|끄지\s*마|안\s*(?:켜|꺼|바꿔)|원하지\s*않/iu;

function cleanClause(raw) {
  let text = raw.trim().replace(/^(?:现在|現在|此刻|那么|那就|now\s+|그럼\s*|지금\s*)/iu,'').trim();
  text = text.replace(/^(?:(?:hi|hey|hello)\s+)?(?:dino|迪诺|迪諾)(?:[，,:：\s]+|$)/iu,'').trim();
  text = text.replace(/^(?:请你|請你|请|請|麻烦你?|麻煩你?|帮我|幫我|please\s+|(?:can|could|would) you\s+|제발\s*|부디\s*)/iu,'').trim();
  return text.replace(/(?:可以吗|好不好|好吗|吧|呀|啊|呢|一下|\s+please|\s+for me)$/iu,'').trim()
    .replace(/(?:\s+dino|迪诺|迪諾)$/iu,'').trim();
}

function selectedColor(text) {
  return exactColor(text) || commandPatterns.find(({patterns}) => patterns.some(pattern => pattern.test(text)))?.color;
}

function percentNumber(text) {
  if (/^\d+(?:\.\d+)?$/.test(text)) return Number(text);
  if (text === '一百' || text === '百') return 100;
  const digits = '零一二三四五六七八九';
  if (text === '两') return 2;
  if (text.length === 1 && digits.includes(text)) return digits.indexOf(text);
  const match = /^([一二三四五六七八九])?十([一二三四五六七八九])?$/.exec(text);
  return match ? (match[1] ? digits.indexOf(match[1]) : 1)*10 + (match[2] ? digits.indexOf(match[2]) : 0) : NaN;
}
function brightnessControl(text) {
  const absolute = /^(?:(?:把)?亮度(?:调到|调成|设为|设置为|设置成|到|为|是)?\s*)?(\d+(?:\.\d+)?)\s*(?:%|％|百分比)$/iu.exec(text)
    || /^(?:set\s+)?(?:the\s+)?brightness(?:\s+to|\s+at|\s+of)?\s+(\d+(?:\.\d+)?)\s*(?:%|percent)$/iu.exec(text)
    || /^(?:밝기(?:를|는)?\s*)?(\d+(?:\.\d+)?)\s*(?:%|퍼센트)(?:로)?(?:\s*(?:해\s*줘|해주세요|설정해\s*줘|조절해\s*줘))?$/iu.exec(text)
    || /^(?:把)?亮度(?:调到|调成|设为|设置为|到|为)?百分之([零一二三四五六七八九十百两\d.]+)$/u.exec(text);
  if (absolute) {
    const amount = percentNumber(absolute[1]);
    if (Number.isFinite(amount)) return {brightness:clampBrightness(amount/100)};
  }
  if (/^(?:(?:再|更|稍微)?(?:调)?亮(?:一点|一些|点)|太暗了?|有点暗|(?:(?:make (?:it|the (?:lamp|light))|a (?:little|bit))\s+)?brighter|(?:it['’]s\s+)?too dark|(?:조금|좀|더)?\s*밝게(?:\s*(?:해\s*줘|해주세요))?|너무\s*어두워(?:요)?)$/iu.test(text)) return {brightnessDelta:.1};
  if (/^(?:(?:再|更|稍微)?(?:调)?暗(?:一点|一些|点)|太亮了?|有点亮|(?:(?:make (?:it|the (?:lamp|light))|a (?:little|bit))\s+)?(?:dimmer|darker)|(?:it['’]s\s+)?too bright|(?:조금|좀|더)?\s*어둡게(?:\s*(?:해\s*줘|해주세요))?|너무\s*밝아(?:요)?)$/iu.test(text)) return {brightnessDelta:-.1};
  return null;
}

const off = /^(?:(?:我)?(?:要|想|想要))?(?:关灯|关掉(?:灯|灯光|电灯)|关闭(?:灯|灯光|照明)|熄灯|把(?:灯|灯光|电灯)(?:关掉|关闭|关了)|(?:灯|灯光|电灯)(?:关掉|关闭|熄灭|关了))$|^(?:拜拜|再见|再見|晚安|我要走了|我走了|我要离开了|我要離開了|我先走了|[滚滾](?:吧)?)$|^(?:(?:turn|switch|shut) off (?:the )?(?:lamp|light|lights)|(?:turn|switch|shut) (?:the )?(?:lamp|light|lights) off)$|^(?:good ?night|goodbye|bye(?: bye)?|see you(?: later| tomorrow)?|i['’]m leaving|i am leaving|i['’]m going(?: out| away)?|i am going(?: out| away)?|i (?:have to|need to) (?:go|leave)|go away)$|^(?:잘\s*자(?:요)?|안녕히(?:\s*(?:계세요|가세요|주무세요))?|잘\s*있어(?:요)?|(?:나\s*)?(?:갈게(?:요)?|간다|나갈게(?:요)?)|꺼져|(?:불|전등|조명|램프)(?:을|를)?\s*(?:꺼(?:\s*줘|주세요|줘요)?|꺼라|끄자))$/iu;
const on = /^(?:(?:我)?(?:要|想|想要))?(?:开灯|開燈|打开(?:灯|灯光|电灯)|把(?:灯|灯光|电灯)打开|亮灯)$|^(?:(?:turn|switch) on (?:the )?(?:lamp|light|lights)|(?:turn|switch) (?:the )?(?:lamp|light|lights) on)$|^(?:불|전등|조명|램프)(?:을|를)?\s*(?:켜(?:\s*줘|주세요|줘요)?|켜라)$/iu;
const nextColor = /^(?:再)?(?:换|換)(?:成)?(?:一个|个|一种|种|一套|套|其他|其它|别的|別的)(?:颜色|顏色|配色)$|^(?:换|換)(?:颜色|顏色|配色)$|^(?:(?:change|switch) (?:the |this |my )?(?:colou?r|palette)|(?:use |give me )?another (?:colou?r|palette))$|^다른\s*(?:색|색상|팔레트)(?:으로|로)?(?:\s*(?:바꿔(?:\s*줘|주세요)?|해\s*줘|주세요))?$/iu;

/** Interpret common direct basic-light operations; a disclosure otherwise returns null. */
export function parseLampControl(input) {
  if (typeof input !== 'string' || !input.trim()) return null;
  const source = input.trim().slice(0,2000).normalize('NFKC');
  const unquoted = source.replace(/“[^”]*”|「[^」]*」|『[^』]*』|‘[^’]*’|"[^"\n]*"|(?<![\p{L}\p{N}])'[^'\n]+'(?![\p{L}\p{N}])/gu,(quote,offset) => {
    const label = quote.slice(1,-1).trim();
    const before = source.slice(0,offset);
    return exactColor(label) && /(?:换成|改成|使用|用|要|give me\s*|use\s*|choose\s*|to\s*)$/iu.test(before) ? label : ' ';
  });
  const clauses = unquoted.split(/([。!！;；?？\n]+|\.(?!\d)|[，,]+|\b(?:but|however|instead)\b|但是|不过|不過|可是|然而|但|대신|말고)/iu);
  const result = {};
  let reportedScope = false;
  for (const raw of clauses) {
    if (/^(?:[。!！;；?？\n]+|\.(?!\d))$/u.test(raw)) { reportedScope = false; continue; }
    let text = cleanClause(raw);
    if (!text) continue;
    if (descriptive.test(text) || reported.test(text)) { reportedScope = true; continue; }
    // A comma after “for example” or “my friend said” does not turn the
    // following quotation into a command. A new first-person/current request can.
    if (reportedScope) {
      if (!/^(?:现在|現在|此刻|那就|我(?:现在|現在)?(?:想|要)|now\b|i (?:want|need|would like)\b|i['’]d like\b|지금|나는|저는)/iu.test(raw.trim())) continue;
      reportedScope = false;
    }
    // Preserve a positive replacement in one unpunctuated correction, while
    // never reinterpreting “不要改成粉色” as a positive instruction.
    const correction = /^(?:不要|别用|別用|不用|不想要|不喜欢|不喜歡|不是)(.+?)(改成|换成|換成|使用|用|给我|給我)(.+)$/u.exec(text);
    if (correction && exactColor(correction[1].trim())) text = correction[2]+correction[3];
    if (negated.test(text)) continue;
    if (off.test(text)) return {power:'off'};
    if (on.test(text)) { result.power = 'on'; continue; }
    const color = selectedColor(text);
    if (color) { result.color = color; continue; }
    if (nextColor.test(text)) { result.color = 'next'; continue; }
    const brightness = brightnessControl(text);
    if (brightness) {
      delete result.brightness; delete result.brightnessDelta;
      Object.assign(result,brightness);
    }
  }
  return Object.keys(result).length ? result : null;
}
