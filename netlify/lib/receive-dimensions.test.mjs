import test from 'node:test';
import assert from 'node:assert/strict';
import { lookupReceiveDimensions, mergeDimensions, dimensionIdentityMatches, dimensionWarnings } from './receive-dimensions.mjs';

test('Amazon then UPCitemdb supply dimensions; saved Floor values only fill gaps', () => {
  const result = mergeDimensions(
    { product_width_in: undefined, aspects: { product_height_in: 8, product_width_in: 2 }, package_length_in: 11 },
    { item: { width_in: 3, length_in: 2, weight_lb: 0.7 }, package: { width_in: 4 } },
    { package: { width_in: 5 } },
  );
  assert.equal(result.values.product_height_in, 8);
  assert.equal(result.sources.product_height_in, 'Floor');
  assert.equal(result.values.package_length_in, 11);
  assert.equal(result.sources.package_length_in, 'Floor');
  assert.equal(result.values.package_width_in, 4);
  assert.equal(result.sources.package_width_in, 'Amazon');
  assert.equal(result.values.package_height_in, null);
  assert.equal(result.sources.package_height_in, undefined);
  assert.equal(result.values.package_weight_lb, null);
});

test('unknown measurements stay unknown', () => {
  const result = mergeDimensions(null, null, null);
  assert.equal(Object.values(result.values).every(value => value == null), true);
});

test('a UPC-linked Amazon 24 oz can cannot supply dimensions for the 19.2 oz can', () => {
  const identity = {brand:'White Claw',title:'White Claw Black Cherry 19.2 fl oz Can',size:'19.2 fl oz',variant:'Black Cherry'};
  assert.equal(dimensionIdentityMatches({title:'White Claw Hard Seltzer Black Cherry 24 Fl. Oz.'}, identity),false);
  assert.equal(dimensionIdentityMatches({title:'White Claw Black Cherry Hard Seltzer 19.2 fl oz Can'}, identity),true);
});

test('old estimated weights cannot become sourced shipping measurements', () => {
  const result = mergeDimensions({package_weight_lb:4,dim_sources:{weight_lb:'estimated'}},
    {item:{weight_lb:2}}, null);
  assert.equal(result.values.product_weight_lb,2);
  assert.equal(result.values.package_weight_lb,null);
});

test('rejecting a non-matching catalog size does not warn when Amazon supplied usable measurements', () => {
  const result = mergeDimensions(null, { package: { length_in: 9, weight_lb: 0.77 } }, null);
  assert.deepEqual(dimensionWarnings(result.values), []);
});

test('the plain measurement warning appears only when no usable measurement exists', () => {
  assert.deepEqual(dimensionWarnings({package_length_in: null, package_weight_lb: null}),
    ['No size found. Measure on mat.']);
  assert.deepEqual(dimensionWarnings({product_height_in: 5, package_weight_lb: null}), []);
});

test('exact Febreze barcode accepts abbreviated Linen marketing text, preserving Amazon provenance', () => {
  const identity = {brand:'Febreze',title:'Febreze Air Effects Air Freshener Spray, Linen & Sky, 8.8 oz',size:'8.8 oz',variant:'Linen & Sky'};
  const catalog = {brand:'Febreze',title:'Febreze, Air Effects Linen, 8.8 Ounce',aspects:{Size:'8.8 Ounce (Pack of 1)'}};
  assert.equal(dimensionIdentityMatches(catalog,identity,{exactBarcode:true}),true);
  assert.equal(dimensionIdentityMatches({...catalog,title:'Febreze Air Effects Linen 17.6 Ounce',aspects:{}},identity,{exactBarcode:true}),false);
  assert.equal(dimensionIdentityMatches({...catalog,title:'Febreze Air Effects Linen 8.8 oz 3-Pack',aspects:{}},identity,{exactBarcode:true}),false);
  const merged = mergeDimensions({package_length_in:9.53,dim_sources:{length_in:'Amazon'}},null,null);
  assert.equal(merged.sources.package_length_in,'Amazon');
});

test('store-label dimensions use the confirmed identity, never the retailer barcode', async () => {
  let searchInput;
  const identity = { brand:'ACHIM', title:'ACHIM Buffalo Check Window Curtain Panel 42 x 84 in Sage/Cream',
    model:'Buffalo Check Window Curtain Panel', size:'42 x 84 in', color:'Sage/Cream', variant:'Buffalo Check' };
  const detail = { found:true, item:{ brand:'ACHIM', title:identity.title,
    item:{ height_in:84, width_in:42, length_in:null, weight_lb:null },
    package:{ length_in:11.65, width_in:8.98, height_in:1.5, weight_lb:1.01 } } };
  const result = await lookupReceiveDimensions(null,'store','490680352443',identity,{source:'amazon',
    searchCatalog:async (_store,input)=>{ searchInput=input; return {asin:'B0EXAMPLE',brand:'ACHIM',title:identity.title}; },
    itemByIdentifier:async()=>detail,
  });
  assert.equal(searchInput.upc,'');
  assert.equal(result.values.product_width_in,42);
  assert.equal(result.values.product_height_in,84);
  assert.equal(result.values.package_weight_lb,1.01);
});

test('a photo identify with no barcode still fills dimensions from the confirmed name', async () => {
  const identity = { brand: 'Soundcore', title: 'Soundcore Boom 2 Bluetooth Speaker', model: 'Boom 2', size: '' };
  const detail = { found: true, item: { brand: 'Soundcore', title: identity.title,
    item: { height_in: 4.1, width_in: 8.2, length_in: 8.2, weight_lb: 1.2 },
    package: { length_in: 9.1, width_in: 8.6, height_in: 4.8, weight_lb: 1.7 } } };
  const result = await lookupReceiveDimensions(null, 'store', '', identity, {
    searchCatalog: async () => ({ asin: 'B0SPEAKER', brand: 'Soundcore', title: identity.title }),
    itemByIdentifier: async () => detail,
  });
  assert.equal(result.values.package_length_in, 9.1);
  assert.equal(result.values.package_weight_lb, 1.7);
  assert.equal(result.values.product_height_in, 4.1);
  assert.equal(result.sources.package_weight_lb, 'Amazon');
});

test('photo-confirmed curtain dimensions reject a same-pattern wrong length', () => {
  const identity = {brand:'ACHIM',title:'ACHIM Buffalo Check Window Curtain Panel 42 x 84 in Sage/Cream',
    variant:'Buffalo Check',size:'42 x 84 in'};
  assert.equal(dimensionIdentityMatches({brand:'ACHIM',title:'ACHIM Buffalo Check Window Curtain Panel 42 x 63 in Sage'},identity),false);
  assert.equal(dimensionIdentityMatches({brand:'ACHIM',title:'ACHIM Buffalo Check Window Curtain Panel 42 x 84 in Sage'},identity),true);
});
