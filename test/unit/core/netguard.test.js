// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertSafeUrl, isLocalName, isPrivateAddress } from '../../../src/core/netguard.js';
import { PolicyError } from '../../../src/core/errors.js';

test('isPrivateAddress: IPv4 ranges', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1']) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '100.63.255.255', '193.0.0.1']) assert.equal(isPrivateAddress(ip), false, ip);
});

test('isPrivateAddress: every IPv6 spelling of a private IPv4 address is caught', () => {
  const privateOnes = [
    '::1', '::', '::ffff:127.0.0.1', '::ffff:7f00:1', '0:0:0:0:0:ffff:7f00:0001', '::ffff:a9fe:a9fe', '::ffff:169.254.169.254',
    '::127.0.0.1', '::7f00:1', '2002:7f00:1::', '2002:c0a8:0101::1', '64:ff9b::7f00:1', '64:ff9b::10.0.0.1', '2001:0:1234::1',
    'fc00::1', 'fd12:3456::1', 'fe80::1', 'fe80::1%eth0', 'fec0::1', 'ff02::1', 'not-an-ip', '',
  ];
  for (const ip of privateOnes) assert.equal(isPrivateAddress(ip), true, ip);
  for (const ip of ['2606:4700:4700::1111', '2001:4860:4860::8888', '::ffff:8.8.8.8', '::ffff:808:808', '2002:0808:0808::1', '64:ff9b::808:808']) {
    assert.equal(isPrivateAddress(ip), false, ip);
  }
});

test('assertSafeUrl refuses local targets in every disguise and accepts public ones', async () => {
  const lookup = async (/** @type {string} */ host) => (host === 'internal.example' ? ['10.0.0.5'] : host === 'mixed.example' ? ['8.8.8.8', '127.0.0.1'] : ['93.184.216.34']);
  for (const url of [
    'http://localhost/', 'http://app.localhost:3000/', 'http://127.0.0.1/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://[::127.0.0.1]/',
    'http://[2002:7f00:1::]/', 'http://169.254.169.254/latest/meta-data', 'http://internal.example/', 'http://mixed.example/', 'http://printer.local/',
    'ftp://example.com/', 'file:///etc/passwd', 'http://user:pw@example.com/', 'not a url', 'http://0/', 'http://2130706433/', 'http://0x7f.1/',
  ]) {
    await assert.rejects(assertSafeUrl(url, { lookup }), PolicyError, url);
  }
  assert.equal((await assertSafeUrl('https://example.com/a?b=1', { lookup })).hostname, 'example.com');
  assert.equal((await assertSafeUrl('http://[2606:4700:4700::1111]/', { lookup })).hostname, '[2606:4700:4700::1111]');
  assert.equal((await assertSafeUrl('http://127.0.0.1:8080/x', { allowLocal: true })).port, '8080');
});

test('isLocalName recognises what is local as written, without a name server', () => {
  for (const url of [
    'http://localhost/', 'https://LOCALHOST./', 'https://a.localhost/', 'https://printer.local/', 'https://db.internal/', 'https://nas.home.arpa/',
    'https://intranet/', 'http://127.0.0.1/', 'http://2130706433/', 'https://10.0.0.1:8443/', 'https://169.254.169.254/', 'https://[::1]/',
    'https://[::ffff:127.0.0.1]/', 'https://[::ffff:8.8.8.8]/', 'https://[fd00::1]/', 'https://[64:ff9b::10.0.0.1]/',
  ]) assert.equal(isLocalName(new URL(url)), true, url);
  for (const url of [
    'https://example.org/', 'https://example.org./', 'https://localhost.example.org/', 'https://internal.example.org/', 'https://thelocal.se/',
    'https://home.arpa.example/', 'https://8.8.8.8/', 'https://[2606:4700:4700::1111]/', 'https://xn--bcher-kva.example/',
  ]) assert.equal(isLocalName(new URL(url)), false, url);
});
