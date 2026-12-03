#!/usr/bin/env node
// Copyright (c) Meta Platforms, Inc. and affiliates.

// Scratch evidence driver for iOS Simulator Safari takes. Never merged.
// Each workflow step runs one subcommand. The plan is run.json beside this
// file; every output path sits under RUNNER_TEMP.
//   plan      checks run.json and each planned pull request's head, and prints
//             head=, base=, profiles=, builds=, outside_head= and
//             outside_base= for $GITHUB_OUTPUT
//   prepare   adds the harness pages to every planned Storybook build, after
//             checking that each build's stamp names its planned commit
//   boot      creates and boots the planned simulator; for the `reduce`
//             profile it sets Reduce Motion and reads it back
//   project   fetches the pinned XcodeGen release, checks its sha256, and
//             generates the UI test project
//   build     builds the UI test bundle for that simulator
//   takes     serves the builds and runs every planned take: the keyboard
//             takes and the outside-tap takes of run.json's `outside` block,
//             alternating a base-and-head pair at a time; before the first
//             take, and again before each take, it waits for the runner load
//             to settle, the same way for base and head; it writes the takes
//             file after each take
//   summary   writes one JSON file per take and a table per kind, and exits
//             red when a take lacks a complete reading or a passing XCUITest
// Option: --profile normal|reduce (boot, takes, summary).

import {execFileSync, spawn, spawnSync} from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEMP = process.env.RUNNER_TEMP || os.tmpdir();
const SB = path.join(TEMP, 'sb');
const OUT = path.join(TEMP, 'out');
const DD = path.join(TEMP, 'dd');
const PROJECT = path.join(HERE, 'SafariEvidence.xcodeproj');
const PORT = 8800;
const BUILDS = ['head', 'base'];
// The outside-tap takes' builds: run.json's `outside` head and base.
const OUTSIDE_BUILDS = ['outside-head', 'outside-base'];
const LAYERS = ['menu', 'alert'];
// The outside-tap takes' entrance length, so the first tap lands inside it.
const LENGTHEN_MS = 4000;
const PROFILES = ['normal', 'reduce'];
const VIEWPORTS = ['default', 'resizes-content'];
const SAFARI = 'com.apple.mobilesafari';
// XcodeGen, pinned: the release zip and its sha256.
const XCODEGEN_URL = 'https://github.com/yonaskolb/XcodeGen/releases/download/2.49.0/xcodegen.zip';
const XCODEGEN_SHA256 = 'ae5598b33a19ad1e23e775d6648f97375c3529c970905f489358a21055b65e53';
// The only repository whose pull-request heads this workflow builds.
const HEAD_REPOSITORY = 'vjeux/astryx';

const [command, ...args] = process.argv.slice(2);
const option = name => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
};
const plan = JSON.parse(fs.readFileSync(path.join(HERE, 'run.json'), 'utf8'));
const fail = message => {
  console.error(`::error::${message}`);
  process.exit(1);
};
const run = (file, list, options = {}) =>
  execFileSync(file, list, {encoding: 'utf8', maxBuffer: 1 << 28, ...options});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const sha256 = text => crypto.createHash('sha256').update(text).digest('hex');
const note = text => {
  console.log(text);
  fs.appendFileSync(path.join(OUT, 'notes.txt'), `${new Date().toISOString()} ${text}\n`);
};
const readSim = () => JSON.parse(fs.readFileSync(path.join(OUT, 'sim.json'), 'utf8'));
// The planned builds, and the commit each one is built from.
const allBuilds = () => [...BUILDS, ...(plan.outside ? OUTSIDE_BUILDS : [])];
const buildSha = build => (build.startsWith('outside-') ? plan.outside[build.slice('outside-'.length)] : plan[build]);
fs.mkdirSync(OUT, {recursive: true});

// Fails when the pull request's head is not `head`, or comes from another
// repository than the one this workflow builds heads from.
async function checkHead(pr, head) {
  const headers = {Accept: 'application/vnd.github+json'};
  if (process.env.GH_TOKEN) headers.Authorization = `Bearer ${process.env.GH_TOKEN}`;
  const response = await fetch(`https://api.github.com/repos/meta/astryx/pulls/${pr}`, {headers});
  if (!response.ok) fail(`could not read #${pr}: HTTP ${response.status}`);
  const pull = await response.json();
  if (pull.head.sha !== head) fail(`the head of #${pr} moved: it is ${pull.head.sha}, not ${head}.`);
  const headRepository = pull.head.repo?.full_name ?? '-';
  if (headRepository !== HEAD_REPOSITORY) fail(`#${pr}'s head comes from ${headRepository}; this workflow builds heads from ${HEAD_REPOSITORY} only.`);
}

async function planCommand() {
  const sha = /^[0-9a-f]{40}$/;
  if (!sha.test(plan.head ?? '') || !sha.test(plan.base ?? ''))
    fail('run.json: head and base must be full 40-character SHAs.');
  if (!Array.isArray(plan.profiles) || !plan.profiles.length || plan.profiles.some(p => !PROFILES.includes(p)))
    fail(`run.json: profiles must be some of ${PROFILES.join(', ')}.`);
  if (!Array.isArray(plan.viewports) || !plan.viewports.length || plan.viewports.some(v => !VIEWPORTS.includes(v)))
    fail(`run.json: viewports must be some of ${VIEWPORTS.join(', ')}.`);
  if (!Number.isInteger(plan.takes) || plan.takes < 1 || plan.takes > 4) fail('run.json: takes must be 1 to 4.');
  if (!Array.isArray(plan.surfaces) || !plan.surfaces.length) fail('run.json: surfaces must name at least one.');
  for (const surface of plan.surfaces) {
    if (!/^[a-z0-9-]+$/.test(surface.name ?? '') || !/^[a-z0-9-]+--[a-z0-9-]+$/.test(surface.story ?? '') || !surface.field)
      fail(`run.json: each surface needs a name, a story id and a field label: ${JSON.stringify(surface)}`);
  }
  const outside = plan.outside;
  if (outside) {
    if (!Number.isInteger(outside.pr) || !sha.test(outside.head ?? '') || !sha.test(outside.base ?? ''))
      fail('run.json: outside needs a pull request number and full 40-character head and base SHAs.');
    if (!Number.isInteger(outside.takes) || outside.takes < 1 || outside.takes > 4) fail('run.json: outside takes must be 1 to 4.');
    if (!Array.isArray(outside.surfaces) || !outside.surfaces.length) fail('run.json: outside surfaces must name at least one.');
    for (const surface of outside.surfaces) {
      if (!/^[a-z0-9-]+$/.test(surface.name ?? '') || !/^[a-z0-9-]+--[a-z0-9-]+$/.test(surface.story ?? '') || !LAYERS.includes(surface.layer) || !surface.open)
        fail(`run.json: each outside surface needs a name, a story id, a layer (${LAYERS.join(' or ')}) and an open label: ${JSON.stringify(surface)}`);
    }
  }
  if (plan.pr) await checkHead(plan.pr, plan.head);
  if (outside) await checkHead(outside.pr, outside.head);
  console.log(`head=${plan.head}`);
  console.log(`base=${plan.base}`);
  console.log(`profiles=${JSON.stringify(plan.profiles)}`);
  console.log(`builds=${JSON.stringify(allBuilds())}`);
  console.log(`outside_head=${outside?.head ?? ''}`);
  console.log(`outside_base=${outside?.base ?? ''}`);
}

function prepareCommand() {
  for (const build of allBuilds()) {
    const dir = path.join(SB, build);
    const stamp = fs.readFileSync(path.join(dir, 'astryx-build-sha.txt'), 'utf8').trim();
    if (stamp !== buildSha(build)) fail(`the ${build} Storybook was built from ${stamp}, not ${buildSha(build)}.`);
    const page = fs.readFileSync(path.join(dir, 'iframe.html'), 'utf8');
    if (!page.includes('</body>')) fail(`the ${build} iframe.html has no </body>.`);
    const tag = page.match(/<meta\b[^>]*\bname=["']viewport["'][^>]*>/i)?.[0];
    const content = tag?.match(/\bcontent=["']([^"']*)["']/i)?.[1];
    if (!tag || content == null) fail(`the ${build} iframe.html has no viewport meta tag with content.`);
    fs.copyFileSync(path.join(HERE, 'harness.js'), path.join(dir, 'harness.js'));
    const withHarness = page.replace('</body>', '<script src="harness.js"></script></body>');
    fs.writeFileSync(path.join(dir, 'harness-default.html'), withHarness);
    const resizes = tag.replace(content, `${content}, interactive-widget=resizes-content`);
    fs.writeFileSync(path.join(dir, 'harness-resizes-content.html'), withHarness.replace(tag, resizes));
    note(`${build}: built from ${stamp}; iframe.html sha256 ${sha256(page)}; viewport "${content}"`);
  }
}

function bootDevice(udid) {
  run('xcrun', ['simctl', 'boot', udid]);
  run('xcrun', ['simctl', 'bootstatus', udid, '-b']);
}

function bootCommand(profile) {
  if (!PROFILES.includes(profile)) fail(`--profile must be one of ${PROFILES.join(', ')}.`);
  const runtimes = JSON.parse(run('xcrun', ['simctl', 'list', 'runtimes', 'available', '--json'])).runtimes;
  const runtime = runtimes.find(r => r.platform === 'iOS' && r.version === plan.runtime);
  if (!runtime) {
    const offered = runtimes.filter(r => r.platform === 'iOS').map(r => r.version);
    fail(`no available iOS ${plan.runtime} runtime; this runner offers ${offered.join(', ') || 'none'}.`);
  }
  // With no hardware keyboard connected, a focused field brings up the
  // software keyboard.
  run('defaults', ['write', 'com.apple.iphonesimulator', 'ConnectHardwareKeyboard', '-bool', 'false']);
  const udid = run('xcrun', ['simctl', 'create', 'evidence-iphone', plan.deviceType, runtime.identifier]).trim();
  bootDevice(udid);
  if (profile === 'reduce') {
    run('xcrun', ['simctl', 'spawn', udid, 'defaults', 'write', 'com.apple.Accessibility', 'ReduceMotionEnabled', '-bool', 'true']);
    run('xcrun', ['simctl', 'shutdown', udid]);
    bootDevice(udid);
  }
  const read = spawnSync('xcrun', ['simctl', 'spawn', udid, 'defaults', 'read', 'com.apple.Accessibility', 'ReduceMotionEnabled'], {encoding: 'utf8'});
  const reduceMotion = read.status === 0 ? read.stdout.trim() : 'unset';
  if (profile === 'reduce' && reduceMotion !== '1') fail(`Reduce Motion reads ${reduceMotion}, not 1.`);
  if (profile === 'normal' && reduceMotion === '1') fail('Reduce Motion reads 1 for the normal profile.');
  const sim = {
    udid,
    device: plan.device,
    deviceType: plan.deviceType,
    runtime: runtime.identifier,
    runtimeVersion: runtime.version,
    runtimeBuild: runtime.buildversion,
    profile,
    reduceMotion,
  };
  fs.writeFileSync(path.join(OUT, 'sim.json'), `${JSON.stringify(sim, null, 1)}\n`);
  const versions = [
    `date: ${new Date().toISOString()}`,
    `pull request: #${plan.pr ?? '-'}; head ${plan.head}; base ${plan.base}`,
    ...(plan.outside ? [`outside-tap pull request: #${plan.outside.pr}; head ${plan.outside.head}; base ${plan.outside.base}`] : []),
    `harness (this branch's commit): ${process.env.GITHUB_SHA ?? '-'}`,
    `runner image: ${process.env.ImageOS ?? ''} ${process.env.ImageVersion ?? ''}`,
    run('sw_vers', []).trim(),
    run('xcodebuild', ['-version']).trim(),
    `simulator: ${plan.device} (${plan.deviceType}), ${runtime.identifier} ${runtime.version} (${runtime.buildversion}), ${udid}`,
    `profile: ${profile}; Reduce Motion reads ${reduceMotion}`,
  ].join('\n');
  fs.writeFileSync(path.join(OUT, 'versions.txt'), `${versions}\n`);
  console.log(versions);
}

async function projectCommand() {
  const response = await fetch(XCODEGEN_URL);
  if (!response.ok) fail(`could not fetch XcodeGen: HTTP ${response.status}`);
  const zip = Buffer.from(await response.arrayBuffer());
  const got = sha256(zip);
  if (got !== XCODEGEN_SHA256) fail(`XcodeGen zip sha256 is ${got}, not the pinned ${XCODEGEN_SHA256}.`);
  const dir = path.join(TEMP, 'xcodegen');
  fs.rmSync(dir, {recursive: true, force: true});
  fs.mkdirSync(dir, {recursive: true});
  const zipPath = path.join(dir, 'xcodegen.zip');
  fs.writeFileSync(zipPath, zip);
  run('unzip', ['-q', zipPath, '-d', dir]);
  const bin = path.join(dir, 'xcodegen', 'bin', 'xcodegen');
  note(`XcodeGen 2.49.0, zip sha256 ${got}: ${run(bin, ['--version']).trim()}`);
  console.log(run(bin, ['generate', '--spec', path.join(HERE, 'project.yml'), '--project', HERE]).trim());
}

function buildCommand() {
  const sim = readSim();
  const result = spawnSync(
    'xcodebuild',
    ['build-for-testing', '-project', PROJECT, '-scheme', 'EvidenceUITests', '-destination', `id=${sim.udid}`, '-derivedDataPath', DD, 'CODE_SIGNING_ALLOWED=NO'],
    {encoding: 'utf8', maxBuffer: 1 << 28},
  );
  const log = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  fs.writeFileSync(path.join(OUT, 'build-for-testing.txt'), log);
  console.log(log.split('\n').slice(-30).join('\n'));
  if (result.status !== 0) fail(`xcodebuild build-for-testing exited ${result.status}.`);
}

async function waitForServer() {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/head/harness-default.html`);
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await sleep(500);
  }
  fail('the evidence server never answered.');
}

const LOAD_LIMIT = 3.5;

// A simulator's first boot keeps the runner busy for many minutes, and a busy
// runner delays the test runner and Safari. Wait until the one-minute load
// falls below the limit, or until `maxMs` passes, and log each sample.
async function settleLoad(label, maxMs) {
  const deadline = Date.now() + maxMs;
  for (;;) {
    const load = os.loadavg()[0];
    fs.appendFileSync(path.join(OUT, 'load.txt'), `${new Date().toISOString()} ${label} load ${load.toFixed(2)}\n`);
    if (load < LOAD_LIMIT) return {settled: true, load};
    if (Date.now() + 15000 > deadline) return {settled: false, load};
    await sleep(15000);
  }
}

// Opens `url` in Safari and runs the one XCUITest `test` against it. Each
// `simctl openurl` refusal waits 15 s; a third ends the take unopened.
async function openAndTest(sim, row, url, test, testEnv) {
  spawnSync('xcrun', ['simctl', 'terminate', sim.udid, SAFARI]);
  let opened = false;
  for (let attempt = 1; attempt <= 3 && !opened; attempt++) {
    opened = spawnSync('xcrun', ['simctl', 'openurl', sim.udid, url]).status === 0;
    if (!opened) {
      row.openurlRetries += 1;
      note(`${row.label}: openurl attempt ${attempt} failed`);
      await sleep(15000);
    }
  }
  if (!opened) return {...row, opened: false};
  await sleep(8000);
  const bundle = path.join(OUT, `${row.label}.xcresult`);
  const result = spawnSync(
    'xcodebuild',
    ['test-without-building', '-project', PROJECT, '-scheme', 'EvidenceUITests', '-destination', `id=${sim.udid}`, '-derivedDataPath', DD, '-resultBundlePath', bundle, `-only-testing:EvidenceUITests/${test}`, 'CODE_SIGNING_ALLOWED=NO'],
    {
      encoding: 'utf8',
      maxBuffer: 1 << 28,
      timeout: 600000,
      env: {...process.env, TEST_RUNNER_HARNESS_LABEL: row.label, ...testEnv},
    },
  );
  const log = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  fs.writeFileSync(path.join(OUT, `${row.label}-xcodebuild.txt`), log);
  const attachments = path.join(OUT, `${row.label}-attachments`);
  fs.mkdirSync(attachments, {recursive: true});
  const exported = spawnSync('xcrun', ['xcresulttool', 'export', 'attachments', '--path', bundle, '--output-path', attachments], {encoding: 'utf8'});
  const records = log.split('\n').filter(line => line.includes('HARNESS-JSON ')).length;
  note(`${row.label}: xcodebuild exited ${result.status}; ${records} test records; attachments ${exported.status === 0 ? 'exported' : 'not exported'}`);
  return {...row, opened: true, xcodebuildStatus: result.status, attachmentsExported: exported.status === 0};
}

async function take(sim, profile, surface, viewport, index, build) {
  const label = `${build}-${surface.name}-${viewport}-${profile}-${index}`;
  const load = await settleLoad(label, 3 * 60000);
  const row = {label, build, sha: plan[build], surface: surface.name, viewport, profile, take: index, loadSettled: load.settled, loadAtStart: Number(load.load.toFixed(2)), openurlRetries: 0};
  // The harness blurs the field 20 s after its up reading settles, so the
  // test reads the keyboard and taps Done well before that.
  const query = new URLSearchParams({id: surface.story, viewMode: 'story', label, field: surface.field, scroll: 'end', blurAfter: '20000'});
  const url = `http://127.0.0.1:${PORT}/${build}/harness-${viewport}.html?${query}`;
  return openAndTest(sim, row, url, 'KeyboardTakeTests/testKeyboardTake', {TEST_RUNNER_HARNESS_OPEN: surface.open ?? '', TEST_RUNNER_HARNESS_FIELD: surface.field});
}

async function outsideTake(sim, profile, surface, index, build) {
  const label = `${build}-${surface.name}-${profile}-${index}`;
  const load = await settleLoad(label, 3 * 60000);
  const row = {kind: 'outside', label, build, sha: buildSha(build), pr: plan.outside.pr, surface: surface.name, layer: surface.layer, profile, take: index, loadSettled: load.settled, loadAtStart: Number(load.load.toFixed(2)), openurlRetries: 0};
  const query = new URLSearchParams({id: surface.story, viewMode: 'story', label, mode: 'outside', layer: surface.layer, lengthen: String(LENGTHEN_MS)});
  const url = `http://127.0.0.1:${PORT}/${build}/harness-default.html?${query}`;
  return openAndTest(sim, row, url, 'OutsideTapTests/testOutsideTapTake', {TEST_RUNNER_HARNESS_OPEN: surface.open, TEST_RUNNER_HARNESS_CLOSE: surface.close ?? ''});
}

async function takesCommand(profile) {
  const sim = readSim();
  if (sim.profile !== profile) fail(`the simulator was booted for ${sim.profile}, not ${profile}.`);
  const serverLog = fs.openSync(path.join(OUT, 'server.txt'), 'a');
  const server = spawn(process.execPath, [path.join(HERE, 'server.mjs'), SB, String(PORT), path.join(OUT, 'events.jsonl')], {stdio: ['ignore', serverLog, serverLog]});
  await waitForServer();
  spawnSync('xcrun', ['simctl', 'launch', sim.udid, SAFARI]);
  await sleep(20000);
  const start = await settleLoad('start', 20 * 60000);
  if (!start.settled) note(`the runner load did not fall below ${LOAD_LIMIT} in 20 min (last ${start.load.toFixed(2)}); takes go on, and each take counts only when its own start reading settles`);
  const videoLog = fs.openSync(path.join(OUT, `video-${profile}.txt`), 'a');
  const video = spawn('xcrun', ['simctl', 'io', sim.udid, 'recordVideo', '--codec=h264', '--force', path.join(OUT, `${profile}.mp4`)], {stdio: ['ignore', videoLog, videoLog]});
  await sleep(2000);
  // The takes file is written after every take, so a step that times out
  // keeps the takes that ran. Takes alternate which build goes first, and the
  // two kinds alternate a base-and-head pair at a time, so a step that runs
  // out of time still holds pairs of both kinds.
  const rows = [];
  const keep = row => {
    rows.push(row);
    fs.writeFileSync(path.join(OUT, `takes-${profile}.json`), `${JSON.stringify(rows, null, 1)}\n`);
  };
  const keyboardTakes = [];
  for (const surface of plan.surfaces) {
    for (const viewport of plan.viewports) {
      for (let index = 1; index <= plan.takes; index++) {
        for (const build of index % 2 === 1 ? ['base', 'head'] : ['head', 'base']) {
          keyboardTakes.push(() => take(sim, profile, surface, viewport, index, build));
        }
      }
    }
  }
  const outsideTakes = [];
  for (const surface of plan.outside?.surfaces ?? []) {
    for (let index = 1; index <= plan.outside.takes; index++) {
      for (const build of index % 2 === 1 ? ['outside-base', 'outside-head'] : ['outside-head', 'outside-base']) {
        outsideTakes.push(() => outsideTake(sim, profile, surface, index, build));
      }
    }
  }
  for (let i = 0; i < Math.max(keyboardTakes.length, outsideTakes.length); i += 2) {
    for (const run of [...keyboardTakes.slice(i, i + 2), ...outsideTakes.slice(i, i + 2)]) keep(await run());
  }
  const videoDone = new Promise(resolve => video.once('exit', resolve));
  video.kill('SIGINT');
  await Promise.race([videoDone, sleep(30000)]);
  server.kill();
}

// The XCUITest's records for one take, from its xcodebuild log.
function testRecords(label) {
  const logFile = path.join(OUT, `${label}-xcodebuild.txt`);
  const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
  return log
    .split('\n')
    .filter(line => line.includes('HARNESS-JSON '))
    .flatMap(line => {
      try {
        return [JSON.parse(line.slice(line.indexOf('HARNESS-JSON ') + 'HARNESS-JSON '.length))];
      } catch {
        return [];
      }
    });
}

// The three taps on the page's Beneath button and the layer state each one
// must land in.
const CELLS = [
  ['a', 'entering'],
  ['b', 'entered'],
  ['c', 'closed'],
];

function summaryCommand(profile) {
  const takesFile = path.join(OUT, `takes-${profile}.json`);
  if (!fs.existsSync(takesFile)) fail(`no takes ran for ${profile}.`);
  const rows = JSON.parse(fs.readFileSync(takesFile, 'utf8'));
  const eventsFile = path.join(OUT, 'events.jsonl');
  let unreadable = 0;
  const events = (fs.existsSync(eventsFile) ? fs.readFileSync(eventsFile, 'utf8') : '')
    .split('\n')
    .filter(Boolean)
    .flatMap(line => {
      try {
        return [JSON.parse(line)];
      } catch {
        unreadable += 1;
        return [];
      }
    });
  const readingsDir = path.join(OUT, `readings-${profile}`);
  fs.mkdirSync(readingsDir, {recursive: true});
  const takes = [];
  for (const row of rows.filter(r => r.kind !== 'outside')) {
    const page = events.filter(event => event.label === row.label);
    const of = name => page.filter(event => event.event === name);
    const settled = Object.fromEntries(of('settled').map(event => [event.reading.phase, event.reading]));
    const records = testRecords(row.label);
    const test = Object.fromEntries(records.filter(record => record.step !== 'tip').map(record => [record.step, record]));
    const reading = {
      ...row,
      start: of('start')[0] ?? null,
      rest: of('ready')[0]?.reading ?? null,
      up: settled.up ?? null,
      down: settled.down ?? null,
      pageBlur: of('page-blur').length > 0,
      changeLines: of('change').length,
      test,
      tips: records.filter(record => record.step === 'tip'),
    };
    reading.complete = row.opened === true && row.xcodebuildStatus === 0 && test.up?.keyboardShown === true && test.down?.keyboardHidden === true && reading.up != null && reading.up.forced !== true && reading.down != null && reading.down.forced !== true;
    // A take counts only when it is complete and clean: no openurl retry, the
    // field held still before each tap, and the runner load had settled when
    // the take started.
    reading.counts = reading.complete && row.openurlRetries === 0 && test.rest?.still === true && test.up?.still === true && row.loadSettled === true;
    fs.writeFileSync(path.join(readingsDir, `${row.label}.json`), `${JSON.stringify(reading, null, 1)}\n`);
    takes.push(reading);
  }
  const module = r => (r?.keyboardModule ? r.keyboardModule.height : '-');
  const vv = r => (r?.visualViewport ? `${r.visualViewport.height} @ ${r.visualViewport.offsetTop}` : '-');
  const lines = [
    `### iOS Simulator Safari takes (${profile})`,
    '',
    'Raw readings per take are in the artifact. The page reads CSS px; XCUITest reads points.',
    '',
    '| take | keyboard shown / hidden (XCUITest) | keyboard height, pt | module: rest / up / down | visual viewport up (height @ offsetTop) | field in view, up | dismissed by | visual viewport down | openurl retries | field still: rest / up | load settled (1-min load at start) | XCUITest | complete | counts |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const t of takes) {
    const keyboard = t.test.up?.keyboard?.length === 4 ? t.test.up.keyboard[3] : '-';
    const dismissed = t.test.down?.dismissedBy === 'done' ? 'Done' : t.pageBlur ? 'page blur' : '-';
    lines.push(
      `| ${t.label} | ${t.test.up?.keyboardShown ?? '-'} / ${t.test.down?.keyboardHidden ?? '-'} | ${keyboard} | ${module(t.rest)} / ${module(t.up)} / ${module(t.down)} | ${vv(t.up)} | ${t.up?.fieldInView ?? '-'} | ${dismissed} | ${vv(t.down)} | ${t.openurlRetries ?? '-'} | ${t.test.rest?.still ?? '-'} / ${t.test.up?.still ?? '-'} | ${t.loadSettled ?? '-'}${t.loadAtStart == null ? '' : ` (${t.loadAtStart})`} | ${t.xcodebuildStatus === 0 ? 'passed' : `exit ${t.xcodebuildStatus ?? '-'}`} | ${t.complete} | ${t.counts} |`,
    );
  }
  lines.push('', '| pair (surface, viewport, take) | module up | visual viewport up | field in view, up | module down |', '| --- | --- | --- | --- | --- |');
  for (const head of takes.filter(t => t.build === 'head')) {
    const base = takes.find(t => t.build === 'base' && t.surface === head.surface && t.viewport === head.viewport && t.take === head.take);
    if (!base) continue;
    if (!head.counts || !base.counts) {
      lines.push(`| ${head.surface}, ${head.viewport}, ${head.take} | not compared: ${!head.counts ? 'head' : 'base'} take does not count | | | |`);
      continue;
    }
    const same = (a, b) => (JSON.stringify(a) === JSON.stringify(b) ? 'same' : `head ${JSON.stringify(a)}, base ${JSON.stringify(b)}`);
    lines.push(
      `| ${head.surface}, ${head.viewport}, ${head.take} | ${same(module(head.up), module(base.up))} | ${same(vv(head.up), vv(base.up))} | ${same(head.up?.fieldInView ?? null, base.up?.fieldInView ?? null)} | ${same(module(head.down), module(base.down))} |`,
    );
  }
  if (unreadable) lines.push('', `${unreadable} event lines could not be read.`);
  const outside = [];
  for (const row of rows.filter(r => r.kind === 'outside')) {
    const page = events.filter(event => event.label === row.label);
    const taps = page.filter(event => event.event === 'tap');
    const clicks = page.filter(event => event.event === 'beneath-click');
    const layers = page.filter(event => event.event === 'layer');
    const onBeneath = taps.filter(tap => tap.onBeneath === true);
    // A tap owns what happens from its pointerdown to the next one.
    const cells = CELLS.map(([cell, expected], i) => {
      const tap = onBeneath[i];
      if (!tap) return {cell, expected, tapped: false};
      const next = taps.find(other => other.n > tap.n);
      const owns = event => event.ms >= tap.ms && (next == null || event.ms < next.ms);
      return {
        cell,
        expected,
        tapped: true,
        at: tap.layer?.state ?? null,
        msSinceEntered: tap.layer?.msSinceEntered ?? null,
        timed: tap.layer?.state === expected,
        reached: clicks.some(owns),
        layerAfter: layers.filter(owns).map(event => event.state),
      };
    });
    const records = testRecords(row.label);
    const test = Object.fromEntries(records.filter(record => record.step !== 'tip').map(record => [record.step, record]));
    const reading = {...row, start: page.find(event => event.event === 'start') ?? null, taps: taps.length, cells, test, tips: records.filter(record => record.step === 'tip')};
    reading.complete = row.opened === true && row.xcodebuildStatus === 0 && cells.every(c => c.tapped);
    // A take counts only when it is complete, each tap landed in its planned
    // layer state, it had no openurl retry, and the runner load had settled
    // when it started.
    reading.counts = reading.complete && cells.every(c => c.timed) && row.openurlRetries === 0 && row.loadSettled === true;
    fs.writeFileSync(path.join(readingsDir, `${row.label}.json`), `${JSON.stringify(reading, null, 1)}\n`);
    outside.push(reading);
  }
  if (outside.length) {
    const cellText = c => {
      if (!c?.tapped) return 'no tap';
      const after = c.msSinceEntered != null && c.cell === 'b' ? ` (+${c.msSinceEntered} ms)` : '';
      const layer = c.cell === 'b' ? ` / layer after: ${c.layerAfter.join(' → ') || 'no change'}` : '';
      return `${c.at}${after} / ${c.reached ? 'reached' : 'not reached'}${layer}`;
    };
    const cellOf = (t, name) => t.cells.find(c => c.cell === name);
    lines.push(
      '',
      `### Outside taps on the Beneath button: #${plan.outside.pr} (${profile})`,
      '',
      `Each take opens the layer with a finger and taps Beneath (a) while the layer enters (the page lengthens the entrance to ${LENGTHEN_MS} ms), (b) once it has entered, and (c) once it has closed. Each cell reads: the layer's state at the tap, as the page saw it / whether Beneath's own click ran.`,
      '',
      '| take | (a) while entering | (b) once entered | (c) once closed | load settled (1-min load at start) | XCUITest | complete | counts |',
      '| --- | --- | --- | --- | --- | --- | --- | --- |',
    );
    for (const t of outside) {
      lines.push(
        `| ${t.label} | ${cellText(cellOf(t, 'a'))} | ${cellText(cellOf(t, 'b'))} | ${cellText(cellOf(t, 'c'))} | ${t.loadSettled ?? '-'}${t.loadAtStart == null ? '' : ` (${t.loadAtStart})`} | ${t.xcodebuildStatus === 0 ? 'passed' : `exit ${t.xcodebuildStatus ?? '-'}`} | ${t.complete} | ${t.counts} |`,
      );
    }
    lines.push('', '| pair (surface, take) | (a) reached | (b) reached / layer after | (c) reached |', '| --- | --- | --- | --- |');
    for (const head of outside.filter(t => t.build === 'outside-head')) {
      const base = outside.find(t => t.build === 'outside-base' && t.surface === head.surface && t.take === head.take);
      if (!base) continue;
      if (!head.counts || !base.counts) {
        lines.push(`| ${head.surface}, ${head.take} | not compared: ${!head.counts ? 'head' : 'base'} take does not count | | |`);
        continue;
      }
      const same = (a, b) => (JSON.stringify(a) === JSON.stringify(b) ? `same: ${JSON.stringify(a)}` : `head ${JSON.stringify(a)}, base ${JSON.stringify(b)}`);
      const pair = name => [cellOf(head, name), cellOf(base, name)];
      const [ha, ba] = pair('a');
      const [hb, bb] = pair('b');
      const [hc, bc] = pair('c');
      lines.push(`| ${head.surface}, ${head.take} | ${same(ha.reached, ba.reached)} | ${same([hb.reached, hb.layerAfter], [bb.reached, bb.layerAfter])} | ${same(hc.reached, bc.reached)} |`);
    }
  }
  const text = `${lines.join('\n')}\n`;
  fs.writeFileSync(path.join(OUT, `summary-${profile}.md`), text);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  console.log(text);
  const all = [...takes, ...outside];
  const missing = all.filter(t => !t.complete).length;
  const counted = all.filter(t => t.counts).length;
  console.log(`${counted} of ${all.length} takes count (complete, no openurl retry, runner load below ${LOAD_LIMIT} when the take started; keyboard takes: the field still before each tap; outside takes: each tap in its planned layer state).`);
  if (missing) fail(`${missing} of ${all.length} takes lack a complete reading (keyboard takes: the keyboard shown and hidden and settled unforced readings; outside takes: three taps on Beneath) or a passing XCUITest; see readings-${profile}/.`);
}

const profile = option('profile');
switch (command) {
  case 'plan':
    await planCommand();
    break;
  case 'prepare':
    prepareCommand();
    break;
  case 'boot':
    bootCommand(profile);
    break;
  case 'project':
    await projectCommand();
    break;
  case 'build':
    buildCommand();
    break;
  case 'takes':
    await takesCommand(profile);
    break;
  case 'summary':
    summaryCommand(profile);
    break;
  default:
    fail('usage: node drive.mjs plan|prepare|boot|project|build|takes|summary [--profile normal|reduce]');
}
