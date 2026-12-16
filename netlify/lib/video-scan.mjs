import { createHash } from 'node:crypto';
import { requireEnv } from './server.mjs';
import { verifyRetailListings, receivePriceCacheKey } from './receive-price.mjs';

const model = () => process.env.GEMINI_VIDEO_MODEL || 'gemini-3.8-flash';
const api = 'https://generativelanguage.googleapis.com/v1beta/models/';
const identitySchema = {type:'object',properties:{title:{type:'string'},brand:{type:'string'},item_type:{type:'string'},pattern:{type:'string'},model:{type:'string'},variant:{type:'string'},category:{type:'string'},description:{type:'string'},size:{type:'string'},color:{type:'string'},box_sku:{type:'string',description:'Manufacturer carton SKU printed on the box (e.g. KF020315US-01XD-A002), not a UPC'},condition:{type:'string',enum:['New','Open box','Defective/non-sellable','']},confidence:{type:'number'},unit_count:{type:'integer'},options:{type:'array',items:{type:'object',properties:{label:{type:'string'},title:{type:'string'},brand:{type:'string'},model:{type:'string'},color:{type:'string'}},required:['label','title','brand','model','color']}}},required:['title','brand','item_type','pattern','model','variant','category','description','size','color','box_sku','confidence','options']};
const detailSchema = {type:'object',properties:{category:{type:'string'},condition:{type:'string'},condition_notes:{type:'string'},description:{type:'string'},key_features:{type:'array',items:{type:'string'}},upc:{type:'string'},mfr_serial:{type:'string'},ebay_title:{type:'string'},ebay_category:{type:'string'},ebay_item_specifics:{type:'object',additionalProperties:{type:'string'}},
  manufacturer_model:{type:'string'},model_source_url:{type:'string'},dimension_sources:{type:'object',additionalProperties:{type:'string'}},
  dimension_types:{type:'object',additionalProperties:{type:'string',enum:['verified_product','verified_shipping','estimated']}},main_photo_index:{type:'integer'},
  product_height_in:{type:'number'},product_width_in:{type:'number'},product_depth_in:{type:'number'},product_weight_lb:{type:'number'},
  package_length_in:{type:'number'},package_width_in:{type:'number'},package_height_in:{type:'number'},package_weight_lb:{type:'number'},
  dims_source:{type:'string',enum:['verified','estimated']},
  requires_power:{type:'boolean',description:'True if the item needs mains, battery, rechargeable, solar, or any power source to operate'},
  is_electrical:{type:'boolean',description:'True for electrical/electronic devices including chargers and powered accessories'},
  is_camera:{type:'boolean',description:'True for cameras, camcorders, webcams, DSLR/mirrorless bodies (not phone cases alone)'},
  is_charger_or_cable:{type:'boolean',description:'True for chargers, power adapters, charging docks, power cords, USB/HDMI/data cables'}},
  required:['category','condition','condition_notes','description','key_features','upc','mfr_serial','ebay_title','ebay_category','ebay_item_specifics','requires_power','is_electrical','is_camera']};
const pricesSchema={type:'object',properties:{prices:{type:'array',items:{type:'object',properties:{
  store:{type:'string'},price_cents:{type:'integer'},url:{type:'string'},pack_size:{type:'integer'},
  approximate:{type:'boolean'},product_name:{type:'string'}},
  required:['store','price_cents','url','pack_size','approximate','product_name']}}},required:['prices']};

async function gemini(parts,{schema,search=false,maxOutputTokens=500,signal,maxAttempts,modelName=model()}={}) {
  let input=0,output=0,queries=0;
  const attempts=maxAttempts ?? (schema?2:1);
  for(let attempt=0;attempt<attempts;attempt++){
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),90_000);
    try {
      const budget=attempt?Math.min(6000,Math.max(maxOutputTokens+600,Math.ceil(maxOutputTokens*1.5))):maxOutputTokens;
      const response=await fetch(`${api}${encodeURIComponent(modelName)}:generateContent`,{method:'POST',signal:signal?AbortSignal.any([controller.signal,signal]):controller.signal,
        headers:{'Content-Type':'application/json','x-goog-api-key':requireEnv('GEMINI_API_KEY')},
        body:JSON.stringify({contents:[{role:'user',parts}],...(search?{tools:[{googleSearch:{}}]}:{}),
          generationConfig:{...(schema?{responseMimeType:'application/json',responseJsonSchema:schema}:{}),
            maxOutputTokens:budget,thinkingConfig:{thinkingLevel:'LOW'}}})});
      const body=await response.json();
      if(!response.ok)throw new Error(`Gemini ${response.status}: ${body.error?.message||'request failed'}`);
      const text=body.candidates?.[0]?.content?.parts?.map(p=>p.text||'').join('')||'';
      const usage=body.usageMetadata||{};
      input+=usage.promptTokenCount||0;
      output+=(usage.candidatesTokenCount||0)+(usage.thoughtsTokenCount||0);
      queries+=(body.candidates?.[0]?.groundingMetadata?.webSearchQueries||[]).filter(Boolean).length;
      let value=text;
      if(schema){try{value=JSON.parse(text)}catch(error){
        console.warn('gemini_structured_response_invalid',JSON.stringify({attempt:attempt+1,
          finishReason:body.candidates?.[0]?.finishReason||'unknown',length:text.length,budget}));
        if(attempt+1<attempts)continue;
        throw new Error(`Gemini returned invalid JSON after retry: ${error.message}`);
      }}else if(!text)throw new Error('Gemini returned no text');
      return {value,input,output,queries,
        sources:(body.candidates?.[0]?.groundingMetadata?.groundingChunks||[])
          .map(chunk=>({title:chunk.web?.title||'',url:chunk.web?.uri||''})).filter(source=>source.url)};
    } finally {clearTimeout(timeout)}
  }
}

export function productKey(item) {
  const brand=String(item.brand||'').trim().toLowerCase();
  const identity=String(item.model||item.title||'').trim().toLowerCase();
  if(!brand||identity.length<4)return null;
  return createHash('sha256').update(`${brand}|${identity}|${String(item.color||'').toLowerCase()}`).digest('hex');
}
export function tokenCost(input,output,modelName=model()) {
  const rate=/gemini-3\.5-flash-lite/.test(modelName) ? [0.30,2.50]
    : /gemini-3\.1-flash-lite/.test(modelName) ? [0.25,1.50]
    : [Number(process.env.GEMINI_INPUT_USD_PER_M||0.75),Number(process.env.GEMINI_OUTPUT_USD_PER_M||3.75)];
  return Number(((input*rate[0]+output*rate[1])/1e6).toFixed(5));
}
export async function identifyFrames(stills,{modelName,maxOutputTokens=1700,receivePhoto=!!0,clerkNote=""}={}) {
  const prompt=receivePhoto
    ? 'Identify the physical product from the visible object, even when no label is readable. Several photos may show different sides of the same sealed carton — combine brand, product name, capacity, and checked model across frames. When the photo is a sealed brown carton or shipping box, carefully read any printed manufacturer SKU / carton code (examples: KF020315US-01XD-A002, HOGA-F2240, H26004BR, V81281, text next to SKU: or Model:) into box_sku exactly as printed — short codes like V81281 still count. when Model: lists several codes with checkboxes, put ONLY the checked model in box_sku (never an unchecked sibling). When Model: lists several color codes separated by slashes, put the full Model: line in box_sku. Read the brand line on the carton header exactly (e.g. VIANIS LIGHTING). When the carton prints a large product name (e.g. DUSK TO DAWN OUTDOOR WALL SCONCE, DUAL COMPARTMENT MOTION SENSOR CAN, or COFFEE TABLE), that printed name MUST be item_type and the core of title — include distinctive phrases like Dusk To Dawn / Dual Compartment, plus capacity/size when shown (e.g. 18.5 Gallon). Do not drop those printed words for a shorter generic title, and never invent extras like “with storage” that are not printed. Never identify a sealed product carton as replacement parts, bag retention rings, lids, filters, refills, or any “compatible with” accessory — those are different SKUs. Never return a stub title of only Product: two words; include the product type plus model code and any visible color/size so the title is complete. Use that code to identify the product when the box has no product photo. Never title or categorize a furniture carton as a shipping box, shipping supply, or cardboard box just because CTN SIZE / G.W. / N.W. markings are visible — those are package marks, not the product. Return brand only when a manufacturer brand is clearly visible or otherwise certain from the carton code; when no brand is visible, return an empty brand string and identify it as unbranded. Return item_type (what the product physically is, such as jewelry organizer box, kitchen pantry cabinet, or motion sensor trash can), pattern, variant/color/material, printed size, and a descriptive title containing item type plus visible size/color/material. A title does not need a brand. Never return a style-only stub such as “Rustic” or “Modern”; if the object itself does not establish the item type and no carton SKU is readable, leave item_type and title empty. The Floor model field means human product type/details, with size/count when visible; never put retailer model/UPC/SKU codes there — put manufacturer carton codes in box_sku instead. unit_count is retail packages being sold, default 1. Set condition to New only if factory seal is visible, Open box only if visibly opened, Defective/non-sellable only if damage is clear; otherwise empty. Never guess dimensions, weight or price. Give options only if two different products are genuinely plausible.'
    : 'Identify the exact product from these ordinary store photos, including angled counter shots. Read the visible label carefully: brand, product line, scent/flavor/color variant, and printed size or count. Title must identify the specific item, e.g. Febreze Air Mist, Linen & Sky, 8.8 oz. Write a factual one-sentence description and a broad category. Variant is the scent/flavor/color or other labeled variant; size is the printed net content or count, NOT shipping weight. ITM/ART, retailer item number, UPC, SKU and serial are NOT manufacturer model numbers; leave model empty unless clearly labeled MODEL/MODELO/MPN or verified by manufacturer. unit_count is how many retail items are in the package being sold (default 1), not bulbs or parts. Never invent measurements, condition or price. Only offer 2-3 choices if two distinct products are genuinely plausible.';
  const hint=String(clerkNote||"").trim().slice(0,400);
  const guided=hint
    ? `${prompt}\n\nClerk note from the person receiving (when they pasted a website description or named the item type such as dining chair, that type MUST appear in item_type and title; do not substitute a different furniture/product type from a vague box photo; only ignore the note when the photo clearly shows a different product): ${hint}`
    : prompt;
  const parts=[{text:guided},
    ...stills.map(bytes=>({inlineData:{mimeType:'image/jpeg',data:bytes.toString('base64')}}))];
  // A photo is billed once. Invalid structured output is an error, not a hidden second image call.
  const found=await gemini(parts,{schema:identitySchema,maxOutputTokens,maxAttempts:1,modelName});
  const options=[...new Map((found.value.options||[]).map(option=>[
    [option.brand,option.model,option.color].join('|').toLowerCase(),option])).values()];
  const candidate=String(found.value.model||'').trim();
  const model=/^\d{5,}$/.test(candidate)?'':candidate;
  return {...found,result:{...found.value,model,unit_count:Math.max(1,Number(found.value.unit_count)||1),options:options.length>=2?options.slice(0,3):[]}};
}
async function fingerprint(bytes) {
  const { default: sharp } = await import('sharp');
  const pixels=await sharp(bytes).resize(9,8,{fit:'fill'}).grayscale().raw().toBuffer();
  let hash=0n;
  for(let y=0;y<8;y++)for(let x=0;x<8;x++)
    hash=(hash<<1n)|(pixels[y*9+x]>pixels[y*9+x+1]?1n:0n);
  return hash.toString(16).padStart(16,'0');
}
function distance(a,b) {
  let bits=BigInt(`0x${a}`)^BigInt(`0x${b}`),count=0;
  while(bits){bits&=bits-1n;count++}
  return count;
}
export async function identifyFramesCached(sb,job,stills) {
  const fingerprints=await Promise.all(stills.map(fingerprint));
  const recent=await sb.from('video_scan_visual_cache').select('fingerprints,identity,created_at')
    .eq('store_id',job.store_id).order('created_at',{ascending:false}).limit(250);
  if(recent.error)throw recent.error;
  const match=(recent.data||[]).find(row=>row.fingerprints.length===fingerprints.length
    &&row.fingerprints.every((hash,index)=>distance(hash,fingerprints[index])<=3)
    &&Date.now()-Date.parse(row.created_at)<30*86400_000);
  if(match)return {result:{...match.identity,visual_reused:true},input:0,output:0,queries:0};
  const found=await identifyFrames(stills);
  if(Number(found.result.confidence)>=0.6&&found.result.brand&&found.result.title&&!found.result.options?.length){
    const fingerprintKey=createHash('sha256').update(fingerprints.join('|')).digest('hex');
    const stored=await sb.from('video_scan_visual_cache').upsert({store_id:job.store_id,
      fingerprint_key:fingerprintKey,fingerprints,identity:found.result,created_at:new Date().toISOString()});
    if(stored.error)throw stored.error;
  }
  return found;
}
function ounces(text) {
  const match=String(text||'').replace(/[-_]/g,' ').match(/\b(\d+(?:\.\d+)?)\s*(?:fl\s*)?oz\b/i);
  return match?Number(match[1]):null;
}
export function cleanPrices(prices,identity={}) {
  const itemSize=ounces(identity.title);
  return (Array.isArray(prices)?prices:[]).filter(p=>Number.isInteger(p.price_cents)&&p.price_cents>0&&p.price_cents<10_000_000&&/^https:\/\//i.test(p.url||'')&&(()=>{
    try {const u=new URL(p.url);return !/^\/(support|help|search)(\/|$)/i.test(u.pathname)&&!/\.\.\./.test(u.href)}catch{return false}
  })()).map(p=>{const listedSize=ounces(p.product_name)||ounces(p.url);
    const sizeMismatch=Boolean(itemSize&&listedSize&&Math.abs(itemSize-listedSize)>0.1);
    return {store:String(p.store||'Retailer').slice(0,80),price_cents:p.price_cents,
    url:String(p.url).slice(0,1500),pack_size:Math.max(1,Math.min(1000,Number(p.pack_size)||1)),
    approximate:Boolean(p.approximate)||sizeMismatch||(/variety/i.test(p.product_name||'')&&!/variety/i.test(identity.title||'')),
    size_mismatch:sizeMismatch,product_name:String(p.product_name||'').slice(0,160)}})
    .sort((a,b)=>Number(a.approximate)-Number(b.approximate)||b.price_cents/a.pack_size-a.price_cents/b.pack_size).slice(0,10);
}
async function resolveRetailUrls(prices,signal) {
  return Promise.all(prices.map(async price=>{
    if(!/^https:\/\/vertexaisearch\.cloud\.google\.com\/grounding-api-redirect\//i.test(price.url))
      return price;
    try {
      const response=await fetch(price.url,{method:'HEAD',redirect:'follow',signal:signal?AbortSignal.any([AbortSignal.timeout(6000),signal]):AbortSignal.timeout(6000)});
      const final=new URL(response.url);
      if(final.protocol==='https:'&&final.hostname!=='vertexaisearch.cloud.google.com'
        &&final.pathname.length>8)return {...price,url:final.href};
    } catch {/* The grounding link remains usable if the store blocks server-side checks. */}
    return price;
  }));
}
async function searchOnce(identity,closer=false,signal,singlePass=false,exactMatch=false) {
  const title=String(identity.title||'');
  const query=[!title.toLowerCase().includes(String(identity.brand||'').toLowerCase())?identity.brand:'',
    title||identity.model,
    identity.model&&!title.toLowerCase().includes(String(identity.model).toLowerCase())?identity.model:'',
    identity.color&&!title.toLowerCase().includes(String(identity.color).toLowerCase())?identity.color:'']
    .filter(Boolean).join(' ').replace(/\s+/g,' ').slice(0,180);
  const prompt=exactMatch
    ? `Use Google Search now for current US retailer product pages for ${closer?'the exact printed product name and size':'the exact barcode and product'}: ${JSON.stringify({title:identity.title,brand:identity.brand,variant:identity.variant,size:identity.size,...(closer?{}:{upc:identity.upc}),pack_count:identity.unit_count||1})}. Find several distinct sellers. Require exact variant/scent, printed size and retail pack count. EXCLUDE multipacks for a single item and any page without a current dollar price. Return the whole-package price, exact page title and product URL; never divide a pack price. No invented URLs or prices. Empty prices if no exact pages.`
    : `Use Google Search now for today's US retail prices of "${query}". Search with one exact product query. Return only verified retailer product pages with current dollar prices, sizes and pack counts. ${closer?'If the exact size is not listed, find a clearly labeled close size or pack and mark approximate=true.':'Include multipacks containing the item, even when a single unit has no listing.'} If the item is a single unit but sold only in a variety pack, give pack_size and mark approximate=true. If no priced product page, return an empty prices array. Do not rely on memory or invent a URL or price.`;
  // One grounded+structured call instead of search-then-parse (cuts ~half the price latency).
  try {
    const combined=await gemini([{text:prompt}],{search:true,schema:pricesSchema,maxOutputTokens:exactMatch?1400:900,signal,maxAttempts:singlePass?1:undefined,
      ...(exactMatch?{modelName:process.env.GEMINI_RETAIL_MODEL||'gemini-3.1-flash-lite-preview'}:{})});
    const prices=cleanPrices(combined.value?.prices,identity);
    if(combined.queries||prices.length||singlePass)return {prices,input:combined.input,output:combined.output,queries:combined.queries};
  } catch (error) {
    console.warn('video_scan_retail_combined_failed',String(error.message||error).slice(0,160));
    if(singlePass)throw error;
  }
  const grounded=await gemini([{text:prompt}],{search:true,maxOutputTokens:1100,signal});
  if(!grounded.queries)return {...grounded,prices:[]};
  const parsed=await gemini([{text:`Extract verified retail prices from these Google-grounded findings. Product: ${JSON.stringify(identity)}. Findings: ${String(grounded.value||'').slice(0,9000)}. Sources: ${JSON.stringify(grounded.sources).slice(0,4000)}. Use only linked product pages and observed prices. If the item is a single can but sold only in a variety pack, give pack_size and mark approximate=true. If a different size or variant, mark approximate=true. If no priced product page, return an empty prices array. Do not invent a URL or price.`}],
    {schema:pricesSchema,maxOutputTokens:800,signal});
  return {prices:cleanPrices(parsed.value.prices,identity),input:grounded.input+parsed.input,
    output:grounded.output+parsed.output,queries:grounded.queries};
}
export async function lookupRetail(sb,job,identity,{signal,singlePass=false,exactMatch=false}={}) {
  const key=exactMatch ? receivePriceCacheKey(identity) : productKey(identity);
  if(key){const cached=await sb.from('video_scan_product_cache').select('lookup,created_at').eq('store_id',job.store_id).eq('product_key',key).maybeSingle();
    if(cached.error)throw cached.error;
    if(cached.data&&(!exactMatch||cached.data.lookup?.retail_match_version===6)&&Date.now()-Date.parse(cached.data.created_at)<
      (cached.data.lookup.retail_prices?.length?30:1)*86400_000){
      // Show cached prices immediately; resolve redirect URLs in the background later if needed.
      return {prices:cleanPrices(cached.data.lookup.retail_prices,identity),input:0,output:0,queries:0,reused:true,cachedDetails:cached.data.lookup};
    }}
  const [first, parallelSecond]=exactMatch&&!singlePass
    ? await Promise.all([searchOnce(identity,false,signal,true,true),searchOnce(identity,true,signal,true,true)])
    : [await searchOnce(identity,false,signal,singlePass,exactMatch),null];
  let prices=[...first.prices,...(parallelSecond?.prices||[])],
    input=first.input+(parallelSecond?.input||0),output=first.output+(parallelSecond?.output||0),
    queries=first.queries+(parallelSecond?.queries||0);
  if(!prices.length&&!singlePass&&!exactMatch){const second=await searchOnce(identity,true,signal);prices=second.prices;input+=second.input;output+=second.output;queries+=second.queries}
  if(exactMatch)prices=await verifyRetailListings(prices,identity);
  // Skip HEAD redirect resolution on the critical path — grounding links still open in-app.
  if(key){const saved=await sb.from('video_scan_product_cache').upsert({store_id:job.store_id,product_key:key,
    lookup:{retail_prices:prices,...(exactMatch?{retail_match_version:6}:{})},created_at:new Date().toISOString()});if(saved.error)throw saved.error}
  return {prices,input,output,queries,reused:false};
}
const marketSchema={type:'object',properties:{kind:{type:'string',enum:['retail','sold','none']},
  prices:{type:'array',items:{type:'object',properties:{store:{type:'string'},price_cents:{type:'integer'},url:{type:'string'},
    pack_size:{type:'integer'},approximate:{type:'boolean'},product_name:{type:'string'}},
    required:['store','price_cents','url','pack_size','approximate','product_name']}}},required:['kind','prices']};
export async function lookupMarket(sb,storeId,identity) {
  const key=productKey(identity);
  let cached;
  if(key){const read=await sb.from('video_scan_product_cache').select('lookup,created_at').eq('store_id',storeId).eq('product_key',key).maybeSingle();
    if(read.error)throw read.error;cached=read.data;
    const saved=cached?.lookup?.market;
    if(saved?.checked_at&&Date.now()-Date.parse(saved.checked_at)<30*86400_000)
      return {...saved,prices:cleanPrices(saved.prices,identity),input:0,output:0,queries:0,reused:true};}
  const name=[identity.brand,identity.title,identity.model&&!/^\d{5,}$/.test(String(identity.model))?identity.model:'']
    .filter(Boolean).join(' ').replace(/\s+/g,' ').slice(0,180);
  const grounded=await gemini([{text:`Search the web ONCE for US prices of ${JSON.stringify(name)}. If retailers sell this exact item new today, list current retailer product pages and dollar prices. If it is old, discontinued, vintage, or collectible, list recent completed sale prices, meaning what buyers actually paid, not asking prices. Say which case it is. Include source links. Do not invent a price or a URL. Keep the answer short.`}],
    {search:true,maxOutputTokens:1100});
  const parsed=grounded.queries?await gemini([{text:`Extract prices from these Google-grounded findings. Product: ${JSON.stringify(identity)}. Findings: ${String(grounded.value||'').slice(0,9000)}. Sources: ${JSON.stringify(grounded.sources||[]).slice(0,4000)}. If the findings are current retail product pages, set kind to retail. If they are completed sales of an old or collectible item, set kind to sold. Otherwise set kind to none and prices to an empty array. Use only linked prices. Do not invent a URL or price.`}],
    {schema:marketSchema,maxOutputTokens:800}):{value:{kind:'none',prices:[]},input:0,output:0};
  const kind=parsed.value?.kind==='retail'||parsed.value?.kind==='sold'?parsed.value.kind:'none';
  const prices=await resolveRetailUrls(cleanPrices(parsed.value?.prices||[],identity));
  const market={kind:prices.length?kind:'none',prices,checked_at:new Date().toISOString()};
  if(key){const saved=await sb.from('video_scan_product_cache').upsert({store_id:storeId,product_key:key,
    lookup:{...(cached?.lookup||{}),market},created_at:cached?.created_at||new Date().toISOString()});
    if(saved.error)throw saved.error;}
  return {...market,input:grounded.input+parsed.input,output:grounded.output+parsed.output,queries:grounded.queries||0,reused:false};
}
export function retailFields(prices,identity={}) {
  const cleaned=cleanPrices(prices,identity);
  const title=String(identity.title||'');
  const packageCount=Math.max(1,Number(identity.unit_count)||1,
    Number(title.match(/\b(\d+)\s*(?:-?\s*pack|sets?\s+of)\b/i)?.[1])||1);
  cleaned.sort((a,b)=>Number(a.approximate)-Number(b.approximate)||
    Number(b.pack_size===packageCount)-Number(a.pack_size===packageCount)||
    b.price_cents/Math.max(1,b.pack_size/packageCount)-a.price_cents/Math.max(1,a.pack_size/packageCount));
  const best=cleaned[0];
  const divisor=best?.pack_size>packageCount?best.pack_size/packageCount:1;
  return {retail_prices:cleaned,msrp_cents:best&&!best.size_mismatch?Math.round(best.price_cents/divisor):null,
    retail_source_name:best?.store||'',retail_source_url:best?.url||''};
}
export async function lookupProductSpecs(sb,job,identity) {
  const key=productKey(identity);
  let cached;
  if(key){const read=await sb.from('video_scan_product_cache').select('lookup,created_at').eq('store_id',job.store_id).eq('product_key',key).maybeSingle();
    if(read.error)throw read.error;cached=read.data;
    if(cached?.lookup?.spec_research&&Date.now()-Date.parse(cached.lookup.spec_at||cached.created_at)<30*86400_000)
      return {text:cached.lookup.spec_research,sources:cached.lookup.spec_sources||[],input:0,output:0,queries:0,reused:true};}
  const name=[identity.brand,identity.title].filter(Boolean).join(' ').slice(0,180);
  const query=`Search the web ONCE for exact product ${JSON.stringify(name)} ${identity.model&&!/^\d{5,}$/.test(identity.model)?identity.model:''}. Find manufacturer/retailer specifications: verified manufacturer model (never ITM/ART, retailer item number or UPC), product dimensions and weight, and carton/shipping dimensions and weight. Give each number with units and source URL. Clearly say when a measurement is absent. Keep under 900 words. Do not invent dimensions.`;
  const found=await gemini([{text:query}],{search:true,maxOutputTokens:1600});
  if(key){const saved=await sb.from('video_scan_product_cache').upsert({store_id:job.store_id,product_key:key,
    lookup:{...(cached?.lookup||{}),spec_research:found.value,spec_sources:found.sources,spec_at:new Date().toISOString()},
    created_at:cached?.created_at||new Date().toISOString()});if(saved.error)throw saved.error;}
  return {text:found.value,sources:found.sources,input:found.input,output:found.output,queries:found.queries,reused:false};
}
export async function enrichVideo(bytes,mimeType,identity,{stills=[],research={text:'',sources:[]},ebayAspects=[]}={}) {
  const media=[...(bytes?.length?[{inlineData:{mimeType,data:bytes.toString('base64')}}]:[]),
    ...stills.map(image=>({inlineData:{mimeType:'image/jpeg',data:image.toString('base64')}}))];
  const found=await gemini([{text:`Create backend inventory data for this exact scanned item. Product identity: ${JSON.stringify({title:identity.title,brand:identity.brand,model:identity.model})}. Verified web research: ${String(research.text||'').slice(0,9000)}. Source URLs: ${JSON.stringify(research.sources||[]).slice(0,4000)}. eBay required/recommended aspect names and allowed values: ${JSON.stringify(ebayAspects).slice(0,6000)}. Watch/listen to the video if supplied; inspect the still photos in their numbered order. Write a useful 2-4 sentence description with features, what's included, and condition notes. Do not merely repeat the title; do not invent condition defects. Identify manufacturer model only if labeled MODEL/MPN or verified by an exact manufacturer/retailer page; never use ITM/ART, retailer item number, UPC, SKU or serial as model. Give product and boxed shipping dimensions/weight in inches/pounds from exact sourced specs when found. Retailer ITEM dimensions are not verified SHIPPING carton dimensions unless the page explicitly calls them package/shipping dimensions. If no shipping measurements exist, estimate conservatively from the footage only when the object has a reliable visual scale; otherwise leave null. dimension_sources maps each populated field to its source URL or 'estimated from video'. dimension_types maps each populated field to 'verified_product' for product/item specs, 'verified_shipping' only for explicitly labeled shipping/package measurements, or 'estimated' for video estimates. Never use verified_product for package fields. Set dims_source='estimated' if any populated field is estimated, otherwise 'verified' if all are sourced. main_photo_index is the 0-based index of the sharpest head-on PRODUCT/BOX FRONT still, not the back. Fill eBay item specifics using exact provided aspect names where known; no fabricated MPN. eBay title max 80 chars. Never set a selling price. Also set requires_power true if the product needs mains, battery, rechargeable, solar or any power to work; is_electrical true for electrical/electronic devices and powered accessories; is_camera true only for cameras/camcorders/webcams/DSLRs; is_charger_or_cable true for chargers, adapters, docks and cables.`},...media],
    {schema:detailSchema,maxOutputTokens:4200});
  return {...found,result:{...found.value,ebay_title:String(found.value.ebay_title||'').slice(0,80)}};
}
