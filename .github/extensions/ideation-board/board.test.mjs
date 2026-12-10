import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runInNewContext } from "node:vm";
import { mutate, readBoard, summary } from "./board.mjs";

test("timeline edits, selection and votes persist across concurrent writers", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ideation-test-"));
    const file = join(dir, "board.json");
    try {
        const old = { id: "old", column: "①不", text: "以前の付箋", cluster: "既存", votes: { 参加者: 1 } };
        await writeFile(file, JSON.stringify({ version: 1, notes: [old] }));
        await Promise.all(Array.from({ length: 10 }, (_, i) => mutate(file, "add", { time: "08:00", kind: "journey", text: `idea ${i}` })));
        let board = await readBoard(file);
        assert.equal(board.notes.length, 11);
        assert.deepEqual(board.notes[0], old);
        const ids = board.notes.slice(1, 3).map(note => note.id);
        await mutate(file, "add", { time: "12:30", kind: "idea", text: "SCAMPER案" });
        await mutate(file, "move", { id: "old", time: "23:59" });
        await mutate(file, "cluster", { ids, label: "似た不便" });
        await mutate(file, "select", { id: ids[0] });
        await Promise.all(Array.from({ length: 2 }, () => mutate(file, "vote", { id: ids[0], voter: "参加者" })));
        await assert.rejects(mutate(file, "vote", { id: ids[0], voter: "参加者" }), /3票/);
        await assert.rejects(mutate(file, "add", { time: "24:00", kind: "idea", text: "不正" }), /時刻/);
        await assert.rejects(mutate(file, "select", { id: "missing" }), /見つかりません/);
        board = await readBoard(file);
        assert.equal(summary(board).voters["参加者"], 3);
        assert.equal(board.selectedNoteId, ids[0]);
        assert.deepEqual(board.notes[0], { ...old, time: "23:59" });
        assert.equal(board.notes.find(note => note.id === ids[1]).cluster, "似た不便");
        assert.equal(board.notes.at(-1).time, "12:30");
        assert.equal(board.notes.at(-1).kind, "idea");
        assert.deepEqual(JSON.parse(await readFile(file, "utf8")), board);
        await assert.rejects(mutate(file, "cluster", { ids: [ids[0], "missing"], label: "broken" }), /見つかりません/);
        assert.equal((await readBoard(file)).notes.find(note => note.id === ids[0]).cluster, "似た不便");
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("whiteboard renders old notes and sends timeline and selection actions", async () => {
    class Element {
        constructor(tag) {
            this.tag = tag; this.children = []; this.events = {}; this.style = {};
            this.classList = {
                add: (...names) => names.forEach(name => this.classes.add(name)),
                remove: (...names) => names.forEach(name => this.classes.delete(name)),
            };
            this.classes = new Set(); this.offsetHeight = 160; this.value = "";
        }
        append(...items) { this.children.push(...items); }
        replaceChildren(...items) { this.children = items; }
        setAttribute() {}
        addEventListener(name, fn) { this.events[name] = fn; }
        querySelector(tag) { return this.children.find(child => child.tag === tag); }
        getBoundingClientRect() { return { top: this.tag === "board" ? 100 : 0 }; }
        closest(tag) { return this.tag === tag ? this : null; }
        focus() { this.focused = true; }
    }
    const nodes = Object.fromEntries(["board", "untimed", "untimed-heading", "decision", "error", "add", "time", "kind", "note"].map(id => [id, new Element(id)]));
    nodes.time.value = "08:00";
    function find(element, id) {
        return element.id === id ? element : element.children.map(child => find(child, id)).find(Boolean);
    }
    const doc = { getElementById: id => nodes[id] || find(nodes.board, id), createElement: tag => new Element(tag) };
    const state = { version: 1, notes: [
        { id: "legacy", text: "以前の付箋", column: "①不", votes: {} },
        { id: "timed", text: "朝の困りごと", time: "08:00", kind: "journey", votes: {} },
        { id: "overlap", text: "近い時刻", time: "08:15", kind: "journey", votes: {} },
    ] };
    const calls = [];
    async function fetch(path, options) {
        if (path === "action") {
            const action = JSON.parse(options.body); calls.push(action);
            if (action.operation === "select") state.selectedNoteId = action.input.id;
            if (action.operation === "add") state.notes.push({ id: "new", ...action.input, votes: {} });
            if (action.operation === "move") state.notes.find(note => note.id === action.input.id).time = action.input.time;
        }
        return { ok: true, json: async () => structuredClone(state) };
    }
    const html = await readFile(new URL("./index.html", import.meta.url), "utf8");
    const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
    runInNewContext(script, { document: doc, fetch, setInterval() {}, requestAnimationFrame: fn => fn() });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(nodes.untimed.children.length, 1);
    assert.equal(nodes["untimed-heading"].hidden, false);
    const card = nodes.board.children.find(child => child.tag === "article");
    assert.equal(card.style.top, "528px");
    const overlapping = nodes.board.children.find(child => child.children.some(item => item.textContent === "近い時刻"));
    assert.notEqual(overlapping.style.left, card.style.left);
    assert.equal(card.children.some(child => child.textContent === "時刻を変更"), false);
    const choose = card.children.find(child => child.textContent === "これに決める");
    await choose.events.click();
    assert.equal(calls[0].operation, "select");
    assert.equal(calls[0].input.id, "timed");
    assert.match(nodes.decision.textContent, /朝の困りごと/);
    nodes.board.events.click({ target: nodes.board, clientY: 100 + 48 + 720 });
    assert.equal(nodes.time.value, "12:00");
    assert.equal(doc.getElementById("marker").style.top, "768px");
    assert.equal(nodes.note.focused, true);
    nodes.kind.value = "idea"; nodes.note.value = "新しい案";
    await nodes.add.events.submit({ preventDefault() {} });
    assert.deepEqual(calls[1], { operation: "add", input: { time: "12:00", kind: "idea", text: "新しい案" } });
    assert.equal(nodes.note.value, "");
    const old = nodes.untimed.children[0], handle = old.children.find(child => child.draggable);
    const transfer = { setData() {} };
    handle.events.dragstart({ clientY: 10, dataTransfer: transfer });
    let prevented = false;
    nodes.board.events.dragover({ dataTransfer: transfer, preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    await nodes.board.events.drop({ clientY: 100 + 48 + 1080 + 10, preventDefault() {} });
    assert.deepEqual(calls[2], { operation: "move", input: { id: "legacy", time: "18:00" } });
    assert.equal(nodes.untimed.children.length, 0);
    const moved = nodes.board.children.find(child => child.children.some(item => item.textContent === "以前の付箋"));
    const movedHandle = moved.children.find(child => child.draggable);
    await movedHandle.events.keydown({ key: "ArrowDown", preventDefault() {} });
    assert.deepEqual(calls[3], { operation: "move", input: { id: "legacy", time: "18:15" } });
    const focusedCard = nodes.board.children.find(child => child.children.some(item => item.textContent === "以前の付箋"));
    assert.equal(focusedCard.children.find(child => child.draggable).focused, true);
});
