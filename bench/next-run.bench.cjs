/*
 * Micro-benchmark for the single next-run computation on the CronTime hot path.
 *
 * Usage:
 *   node bench/next-run.bench.cjs --json
 *   BENCH_DIST=<reference-build-dir> node bench/next-run.bench.cjs --json
 *
 * The same deterministic start value is reused for every call because
 * getNextDateFrom is a pure query over the parsed expression.
 */
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { DateTime } = require('luxon');

const distDir = process.env.BENCH_DIST
	? path.resolve(process.cwd(), process.env.BENCH_DIST)
	: path.join(__dirname, '..', 'dist');
const { CronTime } = require(path.join(distDir, 'time.js'));

const UTC = 'UTC';

const cases = [
	{
		name: 'every-minute-utc',
		mode: 'next',
		cron: '* * * * *',
		tz: UTC,
		start: DateTime.fromISO('2025-06-15T12:00:00Z')
	},
	{
		name: 'every-10min-ms-strip',
		mode: 'next',
		cron: '0 */10 * * * *',
		start: new Date('2018-08-10T02:19:59.999Z')
	},
	{
		name: 'daily-0900-utc',
		mode: 'next',
		cron: '0 0 9 * * *',
		tz: UTC,
		start: DateTime.fromISO('2025-01-01T00:00:00Z')
	},
	{
		name: 'dom-dow-or-combo',
		mode: 'next',
		cron: '0 8 1 * 4',
		tz: UTC,
		start: new Date(Date.UTC(2019, 3, 21, 0, 0))
	},
	{
		name: 'yearly-feb29',
		mode: 'next',
		cron: '0 0 0 29 2 *',
		tz: UTC,
		start: DateTime.fromISO('2026-03-01T00:00:00Z')
	},
	{
		name: 'dst-paris-spring-forward',
		mode: 'next',
		cron: '20 4 * * *',
		tz: 'Europe/Paris',
		start: DateTime.fromISO('2025-03-30T01:59', { zone: 'Europe/Paris' })
	},
	{
		name: 'dst-sydney-rewind',
		mode: 'next-tzarg',
		cron: '30 2 * * *',
		tz: 'Australia/Sydney',
		start: DateTime.fromISO('2025-10-05T00:00', { zone: 'Australia/Sydney' })
	},
	{
		name: 'dst-lordhowe-fallback-30',
		mode: 'next-tzarg',
		cron: '*/30 * * * *',
		tz: 'Australia/Lord_Howe',
		start: DateTime.fromISO('2025-04-05T23:00', {
			zone: 'Australia/Lord_Howe'
		})
	},
	{
		name: 'dst-amman-weekly-forward',
		mode: 'next',
		cron: '30 0 * * 5',
		tz: 'Asia/Amman',
		start: DateTime.fromISO('2018-03-29T23:15', { zone: 'Asia/Amman' })
	},
	{
		name: 'sendAt-e2e-paris',
		mode: 'sendAt',
		cron: '0 */10 * * * *',
		tz: 'Europe/Paris'
	}
];

const ROUNDS = Number(process.env.BENCH_ROUNDS ?? 7);
const WARMUP = Number(process.env.BENCH_WARMUP ?? 500);
const ITER_SCALE = Number(process.env.BENCH_ITER_SCALE ?? 1);
const ITERATIONS = {
	'dst-paris-spring-forward': 2000,
	'dst-sydney-rewind': 2000,
	'dst-lordhowe-fallback-30': 1000,
	'dst-amman-weekly-forward': 2000,
	sendAt: 5000
};
const DEFAULT_ITERATIONS = 5000;

function runCase(testCase) {
	const ct = new CronTime(testCase.cron, testCase.tz);
	const iterations = Math.max(
		100,
		Math.round((ITERATIONS[testCase.name] ?? DEFAULT_ITERATIONS) * ITER_SCALE)
	);

	const invoke = () => {
		if (testCase.mode === 'sendAt') {
			return ct.sendAt();
		}
		if (testCase.mode === 'next-tzarg') {
			return ct.getNextDateFrom(testCase.start, testCase.tz);
		}
		return ct.getNextDateFrom(testCase.start, testCase.tz);
	};

	// sanity: every case must still produce a valid next date
	const probe = invoke();
	if (!probe || !probe.isValid) {
		throw new Error(`bench case ${testCase.name} produced invalid date`);
	}

	for (let i = 0; i < WARMUP; i++) invoke();

	const roundNs = [];
	for (let round = 0; round < ROUNDS; round++) {
		const begin = performance.now();
		for (let i = 0; i < iterations; i++) invoke();
		const elapsedMs = performance.now() - begin;
		roundNs.push((elapsedMs * 1e6) / iterations);
	}

	roundNs.sort((a, b) => a - b);
	const medianNs = roundNs[Math.floor(roundNs.length / 2)];
	return {
		name: testCase.name,
		iterations,
		medianNs: Number(medianNs.toFixed(1)),
		minNs: Number(roundNs[0].toFixed(1)),
		opsPerSec: Math.round(1e9 / medianNs)
	};
}

const results = cases.map(runCase);

if (process.argv.includes('--json')) {
	console.log(JSON.stringify({ distDir, results }, null, 2));
} else {
	for (const result of results) {
		console.log(
			`${result.name.padEnd(34)} ${String(result.medianNs).padStart(9)} ns/call  ` +
				`${result.opsPerSec.toLocaleString()} ops/s`
		);
	}
}
