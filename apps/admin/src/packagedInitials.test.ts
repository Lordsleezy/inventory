import assert from 'node:assert/strict';
import { normalizePackagedInitials, packagedInitialsError } from './packagedInitials.ts';

assert.equal(normalizePackagedInitials('jb'), 'JB');
assert.equal(normalizePackagedInitials('  a b  '), 'AB');
assert.equal(normalizePackagedInitials('J1B2'), 'JB');
assert.equal(normalizePackagedInitials(''), null);
assert.equal(normalizePackagedInitials('abcdefghij'), null);
assert.equal(normalizePackagedInitials('ABCDEFGH'), 'ABCDEFGH');

assert.match(packagedInitialsError('packaged_initials_required'), /initials/i);
assert.match(packagedInitialsError('pack_proof_required'), /pack photo/i);
assert.match(packagedInitialsError('weight_required'), /weight/i);

console.log('packagedInitials.test.ts: ok');
