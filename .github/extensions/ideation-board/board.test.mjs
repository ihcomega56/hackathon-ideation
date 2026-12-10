import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mutate, readBoard, summary } from "./board.mjs";

test("parallel writes persist, votes are limited, and reopening reads disk", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ideation-test-"));
    const file = join(dir, "board.json");
    try {
        await writeFile(file, JSON.stringify({ version: 1, notes: [] }));
        await Promise.all(Array.from({ length: 10 }, (_, i) => mutate(file, "add", { column: "①不", text: `idea ${i}` })));
        let board = await readBoard(file);
        assert.equal(board.notes.length, 10);
        const ids = board.notes.slice(0, 2).map(note => note.id);
        await mutate(file, "cluster", { ids, label: "似た不便" });
        await mutate(file, "move", { id: ids[0], column: "候補" });
        await Promise.all(Array.from({ length: 3 }, () => mutate(file, "vote", { id: ids[0], voter: "参加者" })));
        await assert.rejects(mutate(file, "vote", { id: ids[0], voter: "参加者" }), /3票/);
        await assert.rejects(mutate(file, "vote", { id: ids[1], voter: "別の人" }), /候補列/);
        board = await readBoard(file);
        assert.equal(summary(board).voters["参加者"], 3);
        assert.equal(board.notes.find(note => note.id === ids[1]).cluster, "似た不便");
        assert.deepEqual(JSON.parse(await readFile(file, "utf8")), board);
        await assert.rejects(mutate(file, "cluster", { ids: [ids[0], "missing"], label: "broken" }), /見つかりません/);
        assert.equal((await readBoard(file)).notes.find(note => note.id === ids[0]).cluster, "似た不便");
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
