import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

export const columns = ["①不", "②ジャーニー", "③棚卸し", "④SCAMPER", "⑤掛け算", "候補", "決定"];

export async function readBoard(file) {
    const board = JSON.parse(await readFile(file, "utf8"));
    if (board.version !== 1 || !Array.isArray(board.notes)) throw new Error("ボードの形式が不正です。");
    return board;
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
        return { id: note.id, text: note.text, column: note.column, votes: total };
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
            if (!columns.includes(input.column)) throw new Error("列が不正です。");
            board.notes.push({ id: randomUUID(), column: input.column, text: text(input.text, 200, "付箋"), cluster: "", votes: {} });
        } else if (operation === "move") {
            if (!columns.includes(input.column)) throw new Error("列が不正です。");
            noteById(board, input.id).column = input.column;
        } else if (operation === "cluster") {
            if (!Array.isArray(input.ids) || !input.ids.length) throw new Error("付箋を選んでください。");
            const label = text(input.label, 80, "グループ名");
            const notes = input.ids.map(id => noteById(board, id));
            for (const note of notes) note.cluster = label;
        } else if (operation === "vote") {
            const voter = text(input.voter, 80, "参加者名");
            const note = noteById(board, input.id);
            if (note.column !== "候補") throw new Error("候補列の付箋に投票してください。");
            if ((summary(board).voters[voter] || 0) >= 3) throw new Error("1人3票までです。");
            note.votes ||= {};
            Object.defineProperty(note.votes, voter, { value: (Object.hasOwn(note.votes, voter) ? note.votes[voter] : 0) + 1, enumerable: true, writable: true, configurable: true });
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
