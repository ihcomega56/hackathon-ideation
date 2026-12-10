import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCanvas, joinSession, CanvasError } from "@microsoft/copilot-sdk/extension";
import manifest from "./extension.json" with { type: "json" };
import { readBoard, mutate, summary } from "./board.mjs";

const servers = new Map();
const html = await readFile(join(dirname(fileURLToPath(import.meta.url)), "index.html"));
const boardPath = ctx => join(ctx.workingDirectory || process.cwd(), "ideas", "board.json");

function entry(ctx) {
    const server = servers.get(ctx.instanceId);
    if (!server) throw new CanvasError("board_not_open", "ボードを開いてください。");
    return server;
}

function visibleBoard(board) {
    const result = { ...board };
    delete result.selectedNoteId;
    return result;
}

const handlers = {
    get_board: async ctx => visibleBoard(await readBoard(entry(ctx).file)),
    add_note: async ctx => visibleBoard(await mutate(entry(ctx).file, "add", ctx.input)),
    delete_note: async ctx => visibleBoard(await mutate(entry(ctx).file, "delete", ctx.input)),
    move_note: async ctx => visibleBoard(await mutate(entry(ctx).file, "move", ctx.input)),
    cluster_notes: async ctx => visibleBoard(await mutate(entry(ctx).file, "cluster", ctx.input)),
    vote_summary: async ctx => summary(await readBoard(entry(ctx).file)),
};

async function startServer(file) {
    await readBoard(file);
    const token = randomBytes(24).toString("hex");
    const prefix = `/${token}/`;
    const server = createServer(async (req, res) => {
        try {
            const path = new URL(req.url, "http://localhost").pathname;
            res.setHeader("Cache-Control", "no-store");
            res.setHeader("X-Content-Type-Options", "nosiff");
            if (req.method === "GET" && path === prefix) {
                res.setHeader("Content-Type", "text/html; charset=utf-8");
                res.end(html);
            } else if (req.method === "GET" && path === `${prefix}board`) {
                res.setHeader("Content-Type", "application/json; charset=utf-8");
                res.end(JSON.stringify(visibleBoard(await readBoard(file))));
            } else if (req.method === "POST" && path === `${prefix}action`) {
                if (req.headers.origin !== `http://127.0.0.1:${server.address().port}`) throw new Error("不正なリクエスト元です。");
                let body = "";
                for await (const chunk of req) {
                    body += chunk;
                    if (body.length > 16384) throw new Error("リクエストが大きすぎます。");
                }
                const { operation, input } = JSON.parse(body);
                if (!["add", "move", "vote", "delete", "edit"].includes(operation)) throw new Error("不明な操作です。");
                const result = await mutate(file, operation, input);
                res.setHeader("Content-Type", "application/json; charset=utf-8");
                res.end(JSON.stringify(visibleBoard(result)));
            } else {
                res.writeHead(404).end();
            }
        } catch (error) {
            res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
            res.end(JSON.stringify({ error: error.message }));
        }
    });
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    return { server, file, url: `http://127.0.0.1:${server.address().port}${prefix}` };
}

const [declaration] = manifest.canvases;
await joinSession({ canvases: { definitions: [createCanvas({
    ...declaration,
    actions: declaration.actions.map(action => ({ ...action, handler: handlers[action.name] })),
    open: async ctx => {
        let current = servers.get(ctx.instanceId);
        if (!current) {
            current = await startServer(boardPath(ctx));
            servers.set(ctx.instanceId, current);
        }
        return { title: declaration.displayName, url: current.url };
    },
    onClose: async ctx => {
        const current = servers.get(ctx.instanceId);
        if (current) {
            servers.delete(ctx.instanceId);
            await new Promise(resolve => current.server.close(resolve));
        }
    },
})] } });
