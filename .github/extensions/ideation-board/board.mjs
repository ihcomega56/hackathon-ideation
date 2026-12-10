import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

export async function readBoard(file) {
    const board = JSON.parse(await readFile(file, "utf8"));
    if (board.version !== 1 || !Array.isArray(board.notes)) throw new Error("ボードの形式が不正です。");
    return board;
}

function validTime(value) {
    if (typeof value !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new Error("時刻を入力してください。");
    return value;
}

function text(value, max, name) {
    if (typeof value !== "string" || !value.trim() || value.trim().length > max) throw new Error(`${name}を1〜${max}文字で入力してください。`);
    return value.trim();
}

function noteById(board, id) {
    const note = board.notes.find(item => item.id === id);
    if (!note) throw new Error("付箋が見つかりません。");
    return note;
}

export function summary(board) {
    const voters = Object.create(null);
    const notes = board.notes.map(note => {
        let total = 0;
        for (const [voter, count] of Object.entries(note.votes || {})) {
            voters[voter] = (voters[voter] || 0) + count;
            total += count;
        }
        return { id: note.id, text: note.text, column: note.column, time: note.time ?? null, kind: note.kind ?? null, votes: total };
    });
    return { notes, voters };
}

export async function mutate(file, operation, input) {
    const lock = `${file}.lock`;
    let locked = false;
    for (let attempt = 0; attempt < 100; attempt++) {
        try {
            await mkdir(lock);
            locked = true;
            break;
        } catch (error) {
            if (error.code !== "EEXIST") throw error;
            await sleep(50);
        }
    }
    if (!locked) throw new Error("ボードが使用中です。ロックが残っていないか確認してください。");
    let temporary;
    try {
        const board = await readBoard(file);
        if (!input || typeof input !== "object") throw new Error("入力が不正です。");
        if (operation === "add") {
            if (!["journey", "idea"].includes(input.kind)) throw new Error("付箋の種類が不正です。");
            board.notes.push({ id: randomUUID(), column: input.kind === "journey" ? "②ジャーニー" : "④SCAMPER", kind: input.kind, time: validTime(input.time), text: text(input.text, 200, "付箋"), cluster: "", votes: {} });
        } else if (operation === "move") {
            noteById(board, input.id).time = validTime(input.time);
        } else if (operation === "edit") {
            noteById(board, input.id).text = text(input.text, 200, "付箋");
        } else if (operation === "delete") {
            noteById(board, input.id);
            board.notes = board.notes.filter(note => note.id !== input.id);
        } else if (operation === "cluster") {
            if (!Array.isArray(input.ids) || !input.ids.length) throw new Error("付箋を選んでください。");
            const label = text(input.label, 80, "グループ名");
            const notes = input.ids.map(id => noteById(board, id));
            for (const note of notes) note.cluster = label;
        } else if (operation === "vote") {
            const note = noteById(board, input.id);
            if (input.delta !== 1 && input.delta !== -1) throw new Error("票の変更は1票ずつです。");
            note.votes ||= {};
            if (input.delta === 1) {
                Object.defineProperty(note.votes, "みんな", { value: (Object.hasOwn(note.votes, "みんな") ? note.votes["みんな"] : 0) + 1, enumerable: true, writable: true, configurable: true });
            } else {
                const key = Object.keys(note.votes).find(name => note.votes[name] > 0);
                if (!key) throw new Error("この付箋に入れた票はありません。");
                if (--note.votes[key] === 0) delete note.votes[key];
            }
        } else {
            throw new Error("不明な操作です。");
        }
        temporary = `${file}.${randomUUID()}.tmp`;
        await writeFile(temporary, `${JSON.stringify(board, null, 2)}\n`, { flag: "wx" });
        await rename(temporary, file);
        temporary = undefined;
        return board;
    } finally {
        if (temporary) await rm(temporary, { force: true });
        await rmdir(lock);
    }
}
