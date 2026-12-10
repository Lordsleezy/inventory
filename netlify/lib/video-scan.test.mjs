import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanPrices, retailFields, productKey, identifyFrames } from './video-scan.mjs';

test('a truncated first Gemini identity response retries the same scan frames', async () => {
  const fetchBefore=globalThis.fetch, keyBefore=process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY='test-only';
  let calls=0;
  globalThis.fetch=async (_url,request) => {
    calls++;
    const budget=JSON.parse(request.body).generationConfig.maxOutputTokens;
    assert.equal(budget,calls===1?1400:2100);
    return Response.json({candidates:[{finishReason:calls===1?'MAX_TOKENS':'STOP',content:{parts:[{
      text:calls===1?'{"title":"Fortessa':'{"title":"Fortessa Flatware Set","brand":"Fortessa","model":"","color":"Silver","confidence":0.9,"options":[]}'
    }]}}],usageMetadata:{promptTokenCount:10,candidatesTokenCount:20,thoughtsTokenCount:30}});
  };
  try {
    const found=await identifyFrames([Buffer.from('same captured still')]);
    assert.equal(found.result.title,'Fortessa Flatware Set');
    assert.equal(found.input,20);
    assert.equal(found.output,100);
    assert.equal(calls,2);
  } finally {
    globalThis.fetch=fetchBefore;
    if(keyBefore===undefined)delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY=keyBefore;
  }
});

test('a clerk description is sent with the receive photo identify prompt', async () => {
  const fetchBefore=globalThis.fetch, keyBefore=process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY='test-only';
  let prompt='';
  globalThis.fetch=async (_url,request) => {
    const body=JSON.parse(request.body);
    prompt=body.contents[0].parts[0].text;
    return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{
      text:'{"title":"Soundcore Boom 3i","brand":"Soundcore","model":"speaker","color":"Black","confidence":0.9,"options":[]}'
    }]}}],usageMetadata:{promptTokenCount:10,candidatesTokenCount:20}});
  };
  try {
    const found=await identifyFrames([Buffer.from('speaker still')], {receivePhoto:!!1, clerkNote:'Black Soundcore Boom speaker from electronics pallet'});
    assert.match(prompt, /Clerk note from the person receiving/);
    assert.match(prompt, /item_type and title/);
    assert.match(prompt, /Black Soundcore Boom speaker from electronics pallet/);
    assert.equal(found.result.brand, 'Soundcore');
  } finally {
    globalThis.fetch=fetchBefore;
    if(keyBefore===undefined)delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY=keyBefore;
  }
});

test('a pack price remains visible and MSRP is per unit', () => {
  const prices=cleanPrices([{store:'Target',price_cents:1999,pack_size:12,
    approximate:true,product_name:'Truly Unruly variety pack',
    url:'https://www.target.com/p/-/A-89921372'}]);
  assert.equal(prices.length,1);
  assert.equal(retailFields(prices).msrp_cents,167);
  assert.equal(prices[0].approximate,true);
});
test('rejects non-product links and keeps exact listings ahead of variants', () => {
  const fields=retailFields([
    {store:'Shop',price_cents:5000,url:'https://example.com/search?q=blender'},
    {store:'Other',price_cents:2500,url:'https://example.com/product/other',approximate:true},
    {store:'Best Buy',price_cents:9999,url:'https://example.com/product/bl610',approximate:false},
  ]);
  assert.equal(fields.retail_prices.length,2);
  assert.equal(fields.retail_source_name,'Best Buy');
  assert.equal(productKey({brand:'Ninja',model:'BL610'}),productKey({brand:'ninja',model:'bl610'}));
});
test('a 24 oz listing cannot become the MSRP for a 12 oz can', () => {
  const fields=retailFields([{store:'Wine shop',price_cents:399,pack_size:1,
    product_name:'Truly Unruly Tropical Twist 24 oz can',
    url:'https://shop.example.com/product/truly-24-oz'}],
  {title:'Truly Unruly Tropical Twist 12 fl oz Can'});
  assert.equal(fields.retail_prices[0].approximate,true);
  assert.equal(fields.msrp_cents,null);
});
test('a two-pack received as one unit keeps the full two-pack retail value', () => {
  const fields=retailFields([{store:'Costco',price_cents:9999,pack_size:2,
    product_name:'Philips Sonicare Advanced Clean 2-pack',
    url:'https://www.costco.com/p/sonicare-2-pack'}],
  {title:'Philips Sonicare Advanced Clean Rechargeable Electric Toothbrush 2-Pack'});
  assert.equal(fields.msrp_cents,9999);
});
test('two sets in one box keep the full box retail value', () => {
  const fields=retailFields([{store:'Christmas.com',price_cents:4895,pack_size:2,
    product_name:'Philips Remains Lit Dual Color Mini LED Lights Pack of 2',
    url:'https://christmas.com/philips-lights'}],
  {title:'Philips 200 Mini Lights (2 Sets of 100)',unit_count:1});
  assert.equal(fields.msrp_cents,4895);
});
test('an exact two-pack beats a single-item price when scanning a two-pack', () => {
  const fields=retailFields([
    {store:'Single store',price_cents:6000,pack_size:1,url:'https://example.com/item/single'},
    {store:'Pack store',price_cents:9999,pack_size:2,url:'https://example.com/item/two-pack'},
  ],{title:'Two toothbrushes 2-pack'});
  assert.equal(fields.msrp_cents,9999);
  assert.equal(fields.retail_source_name,'Pack store');
});
