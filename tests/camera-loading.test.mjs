import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const cards = [
  { file: '../examples/camera-overview/ezviz-camera-overview.js', name: 'ezviz-camera-overview' },
  { file: '../examples/camera-gallery/ezviz-snapshot-card.js', name: 'ezviz-camera-gallery' },
];

function loadGallery(card) {
  const classes = new Map();
  const clock = { value: 0 };
  const timers = new Map();
  let timerId = 0;
  const source = readFileSync(new URL(card.file, import.meta.url), 'utf8');
  runInNewContext(source, {
    HTMLElement: class {},
    customElements: {
      get: name => classes.get(name),
      define: (name, value) => classes.set(name, value),
    },
    HTMLMediaElement: { HAVE_METADATA: 1, HAVE_CURRENT_DATA: 2 },
    performance: { now: () => clock.value },
    setTimeout: callback => { timers.set(++timerId, callback); return timerId; },
    clearTimeout: id => timers.delete(id),
  });
  const gallery = Object.create(classes.get(card.name).prototype);
  return { gallery, clock, timers, source };
}

function element() {
  const attributes = new Map();
  return {
    hidden: false,
    textContent: '',
    attributes,
    style: { setProperty: (name, value) => attributes.set(name, value) },
    setAttribute: (name, value) => attributes.set(name, value),
    prepend() {},
    remove() {},
  };
}

function makeTile() {
  return {
    loadProgress: 0,
    playbackReadyAt: null,
    loading: element(),
    percent: element(),
    progress: element(),
    phase: element(),
    stream: element(),
    button: element(),
    article: { isConnected: true },
    camera: { entity: 'camera.example_front' },
  };
}

for (const card of cards) {
  test(`${card.name} estimates progress from observed connection stages`, () => {
    const { gallery, source } = loadGallery(card);
    const tile = makeTile();
    assert.match(source, /width: 52px; height: 52px/);
    gallery.updateLoadingProgress(tile, 0, null);
    assert.equal(tile.percent.textContent, '8%');
    tile.player = element();
    gallery.updateLoadingProgress(tile, 0, null);
    assert.equal(tile.loadProgress, 35);
    gallery.updateLoadingProgress(tile, 0, { readyState: 0 });
    assert.equal(tile.loadProgress, 60);
    gallery.updateLoadingProgress(tile, 0, { readyState: 1 });
    assert.equal(tile.loadProgress, 80);
    gallery.updateLoadingProgress(tile, 0, null);
    assert.equal(tile.loadProgress, 80);
    assert.equal(tile.progress.attributes.get('aria-valuenow'), '80');
  });

  test(`${card.name} keeps slow connections visible below completion`, () => {
    const { gallery } = loadGallery(card);
    const tile = makeTile();
    gallery.updateLoadingProgress(tile, 60000, null);
    assert.ok(tile.loadProgress < 35);
    assert.equal(tile.loading.hidden, false);
    assert.match(tile.phase.textContent, /仍在等待/);
    gallery.updateLoadingProgress(tile, 60000, { readyState: 1 });
    assert.ok(tile.loadProgress <= 95);
    assert.equal(tile.loading.hidden, false);
  });

  test(`${card.name} completes on a playing frame and then hides the overlay`, () => {
    const { gallery, clock } = loadGallery(card);
    const tile = makeTile();
    gallery.updateLoadingProgress(tile, 60000, { readyState: 2, videoWidth: 1920, paused: true });
    assert.ok(tile.loadProgress < 100);
    assert.match(tile.phase.textContent, /点击播放/);
    gallery.updateLoadingProgress(tile, 60000, { readyState: 2, videoWidth: 1920, paused: false });
    assert.equal(tile.loadProgress, 100);
    assert.equal(tile.progress.attributes.get('aria-valuenow'), '100');
    assert.equal(tile.loading.hidden, false);
    clock.value = 249;
    gallery.updateLoadingProgress(tile, 60249, null);
    assert.equal(tile.loading.hidden, false);
    clock.value = 250;
    gallery.updateLoadingProgress(tile, 60250, null);
    assert.equal(tile.loading.hidden, true);
    const second = makeTile();
    gallery.updateLoadingProgress(second, 0, null);
    assert.equal(second.loadProgress, 8);
    assert.equal(tile.loadProgress, 100);
  });

  test(`${card.name} resets on reconnect and ignores old monitor callbacks`, async () => {
    const { gallery, timers } = loadGallery(card);
    const tile = makeTile();
    gallery.isConnected = true;
    gallery.updateControls = () => {};
    gallery.findVideo = () => null;
    gallery.createCameraPlayer = async () => element();
    await gallery.setTileLive(tile, true);
    assert.equal(tile.loadProgress, 8);
    const oldCheck = timers.get(tile.loadingTimer);
    gallery.updateLoadingProgress(tile, 1000, { readyState: 1 });
    assert.ok(tile.loadProgress >= 80);
    await gallery.setTileLive(tile, false, false);
    assert.equal(tile.loading.hidden, true);
    assert.equal(timers.size, 0);
    await gallery.setTileLive(tile, true);
    assert.equal(tile.loadProgress, 8);
    assert.equal(tile.playbackReadyAt, null);
    oldCheck();
    assert.equal(tile.loadProgress, 8);
    assert.equal(timers.size, 1);
  });

  test(`${card.name} clears failed playback and shows feedback`, async () => {
    const { gallery, timers } = loadGallery(card);
    const tile = makeTile();
    tile.liveToken = Symbol();
    gallery.updateControls = () => {};
    gallery.findVideo = () => ({ error: { code: 3 } });
    let feedback = '';
    gallery.showFeedback = (_, message) => { feedback = message; };
    gallery.monitorTile(tile, tile.liveToken);
    await Promise.resolve();
    assert.equal(tile.liveToken, null);
    assert.equal(tile.loading.hidden, true);
    assert.equal(timers.size, 0);
    assert.match(feedback, /失败/);
  });
}
