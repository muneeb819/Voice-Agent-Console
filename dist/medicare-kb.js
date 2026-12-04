"use strict";
/**
 * Medicare call-handling knowledge base.
 *
 * The source document was a sales script that instructed the assistant to deny
 * being an AI and to promise benefits. That content was filtered out (see
 * data/medicare-kb-report.json for every dropped entry and the reason).
 *
 * What ships here is question-level guidance only, and any answer that asserted
 * something unverifiable (being human, being in a location, a benefit being
 * available, an action already taken) was removed, leaving the question.
 */
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getMedicareKb = getMedicareKb;
exports.getMedicareKbStatus = getMedicareKbStatus;
exports.searchMedicareKb = searchMedicareKb;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
let cached = null;
let loadError = null;
function candidatePaths() {
    const override = process.env.VAC_MEDICARE_KB;
    return [
        ...(override ? [path_1.default.resolve(override)] : []),
        path_1.default.resolve(__dirname, '..', 'data', 'medicare-kb.json'),
        path_1.default.resolve(process.cwd(), 'data', 'medicare-kb.json'),
    ];
}
function load() {
    if (cached)
        return cached;
    for (const candidate of candidatePaths()) {
        try {
            if (!fs_1.default.existsSync(candidate))
                continue;
            const parsed = JSON.parse(fs_1.default.readFileSync(candidate, 'utf8'));
            if (!Array.isArray(parsed.entries))
                throw new Error('entries[] missing');
            cached = parsed;
            loadError = null;
            return cached;
        }
        catch (err) {
            loadError = err instanceof Error ? err.message : String(err);
        }
    }
    return null;
}
function getMedicareKb() {
    return load();
}
function getMedicareKbStatus() {
    const kb = load();
    return {
        loaded: Boolean(kb),
        entries: kb ? kb.entries.length : 0,
        counts: kb ? kb.counts : null,
        error: loadError,
    };
}
/** Case-insensitive question search, bounded so a query cannot dump the file. */
function searchMedicareKb(query, limit = 25) {
    const kb = load();
    if (!kb)
        return [];
    const needle = query.trim().toLowerCase();
    if (!needle)
        return kb.entries.slice(0, Math.min(limit, 25));
    const scored = [];
    for (const entry of kb.entries) {
        const q = entry.question.toLowerCase();
        if (q.includes(needle)) {
            scored.push({ entry, score: q.startsWith(needle) ? 2 : 1 });
        }
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, Math.min(limit, 50)).map((s) => s.entry);
}
