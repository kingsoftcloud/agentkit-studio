import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeDownloadEvidence } from '../src/desktop-update-evidence.mjs';
const log = 'Full: 100,000 KB, To download: 10,000 KB (10%)';
const state = {phase:'verifying',transferredBytes:10240000,totalDownloadBytes:10240000};
test('completed Mac ranges must account for the whole transfer, even when progress overcounts', () => {
  const download = ranges => nativeDownloadEvidence({
    log, states: [{ ...state, transferredBytes: state.transferredBytes + 37 }], fullBytes: 102400000, ranges,
  });
  const part = 'bytes 0-4095999/102400000';
  const result = download([part, 'bytes 8192000-14335999/102400000']);
  assert.equal(result.transferredBytes, state.totalDownloadBytes);
  assert.equal(result.actualCompletedProgress, true);
  for (const ranges of [[], [part], [part, null], ['bytes 0-10239999/204800000'], ['bytes 0-102399999/102400000']]) {
    assert.equal(download(ranges).kind, 'not-established');
  }
});
test('a differential plan alone is not real transferred bytes',()=>{
  assert.equal(nativeDownloadEvidence({log,states:[],fullBytes:102400000}).kind,'not-established');
  assert.equal(nativeDownloadEvidence({log,states:[{...state,transferredBytes:100}],fullBytes:102400000}).kind,'not-established');
});
test('completed native differential transfer is smaller than the public full installer',()=>{
  assert.deepEqual(nativeDownloadEvidence({log,states:[state],fullBytes:102400000}),{
    kind:'native-differential',transferredBytes:10240000,fullBytes:102400000,ratioPercent:10,actualCompletedProgress:true});
});
test('full fallback cannot pass differential qualification even after a plan or progress',()=>{
  assert.equal(nativeDownloadEvidence({log:log+' Cannot download differentially',states:[state],fullBytes:102400000}).kind,'full-fallback');
  assert.equal(nativeDownloadEvidence({log,states:[state],fullBytes:10240000}).kind,'not-established');
});
