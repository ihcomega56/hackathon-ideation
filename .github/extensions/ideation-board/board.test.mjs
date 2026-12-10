import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runInNewContext } from "node:vm";
import { mutate, readBoard, summary } from "./board.mjs";

test("timeline edits, votes and deletion persist across concurrent writers", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ideation-test-"));
    const file = join(dir, "board.json");
    try {
        const old = { id: "old", column: "①不", text: "以前の付箋", cluster: "既存", votes: { 参加者: 1 } };
        await writeFile(file, JSON.stringify({ version: 1, notes: [old] }));
        await Promise.all(Array.from({ length: 10 }, (_, i) => mutate(file, "add", { time: "08:00", kind: "journey", text: `idea ${i}` })));
        let board = await readBoard(file);
        assert.equal(board.notes.length, 11);
        const ids = board.notes.slice(1, 3).map(note => note.id);
        await mutate(file, "move", { id: "old", time: "23:59" });
        await mutate(file, "cluster", { ids, label: "似た不便" });
        await Promise.all(Array.from({ length: 2 }, () => mutate(file, "vote", { id: ids[0], voter: "参加者", delta: 1 })));
        await assert.rejects(mutate(file, "vote", { id: ids[0], voter: "参加者", delta: 1 }), /3票/);
        await mutate(file, "vote", { id: ids[0], voter: "参加者", delta: -1 });
        await mutate(file, "vote", { id: ids[0], voter: "参加者", delta: -1 });
        await assert.rejects(mutate(file, "vote", { id: ids[0], voter: "参加者", delta: -1 }), /票はありません/);
        await assert.rejects(mutate(file, "add", { time: "24:00", kind: "idea", text: "不正" }), /時刻/);
        board = await readBoard(file);
        assert.equal(summary(board).voters["参加者"], 1);
        assert.deepEqual(board.notes[0], { ...old, time: "23:59" });
        await mutate(file, "delete", { id: ids[1] });
        await assert.rejects(mutate(file, "delete", { id: ids[1] }), /見つかりません/);
        board = await readBoard(file);
        assert.equal(board.notes.length, 10);
        assert.equal(board.notes.some(note => note.id === ids[1]), false);
        assert.deepEqual(JSON.parse(await readFile(file, "utf8")), board);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("whiteboard renders notes, votes with buttons and deletes after confirmation", async () => {
    class Element {
        constructor(tag) {
            this.tag = tag; this.children = []; this.events = {}; this.style = {}; this.dataset = {}; this.classes = new Set(); this.value = "";
            this.classList = { add: (...n) => n.forEach(x => this.classes.add(x)), remove: (...n) => n.forEach(x => this.classes.delete(x)) };
        }
        append(...items) { this.children.push(...items); }
        replaceChildren(...items) { this.children = items; }
        setAttribute() {}
        addEventListener(name, fn) { this.events[name] = fn; }
        focus() {}
    }
    const ids = ["board", "untimed", "untimed-heading", "error", "add", "time", "kind", "note", "voter", "voter-status"];
    const nodes = Object.fromEntries(ids.map(id => [id, new Element(id)]));
    nodes.time.value = "08:00";
    const doc = { getElementById: id => nodes[id], createElement: tag => new Element(tag), activeElement: {}, body: {} };
    const state = { version: 1, notes: [
        { id: "legacy", text: "以前の付箋", column: "①不", votes: {} },
        { id: "timed", text: "朝の困りごと", time: "08:00", kind: "journey", votes: {} },
    ] };
    const calls = [];
    async function fetch(path, options) {
        if (path === "action") {
            const action = JSON.parse(options.body); calls.push(action);
            if (action.operation === "delete") state.notes = state.notes.filter(note => note.id !== action.input.id);
        }
        return { ok: true, json: async () => structuredClone(state) };
    }
    const html = await readFile(new URL("./index.html", import.meta.url), "utf8");
    const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
    const timers = [];
    runInNewContext(script, { document: doc, fetch, setInterval() {}, setTimeout: fn => timers.push(fn) });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(nodes.untimed.children.length, 1);
    const hourRow = nodes.board.children[8];
    const card = hourRow.children.find(child => child.tag === "article");
    const vote = card.children.find(child => child.className === "vote");
    const [minus, , plus, del] = vote.children;
    await plus.events.click();
    assert.equal(calls.length, 0);
    assert.match(nodes.error.textContent, /名前/);
    nodes.voter.value = "A";
    await plus.events.click();
    await minus.events.click();
    assert.deepEqual(calls.map(call => call.input), [{ id: "timed", voter: "A", delta: 1 }, { id: "timed", voter: "A", delta: -1 }]);
    await del.events.click();
    assert.equal(calls.length, 2);
    assert.equal(del.textContent, "削除?");
    await del.events.click();
    assert.deepEqual(calls[2], { operation: "delete", input: { id: "timed" } });
    assert.equal(nodes.board.children[8].children.some(child => child.tag === "article"), false);
});
