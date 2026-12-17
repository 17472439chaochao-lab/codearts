import { useCallback, useEffect, useState } from "react";
import { mcpAdmin, type McpServer } from "../../kernelApi";

const EXAMPLE_MCP = `{
  "type": "stdio",
  "command": "npx",
  "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"]
}`;

/** 一段 JSON 只用一行说清它是什么传输方式、跑什么命令 */
function mcpSummary(config: unknown): string {
  if (!config || typeof config !== "object") return "";
  const c = config as Record<string, unknown>;
  const type = typeof c.type === "string" ? c.type : "";
  const target =
    typeof c.url === "string"
      ? c.url
      : typeof c.command === "string"
        ? [c.command, ...(Array.isArray(c.args) ? c.args.map(String) : [])].join(" ")
        : "";
  return [type, target].filter(Boolean).join(" · ").slice(0, 120);
}

/**
 * MCP 服务器：壳子只存不解释。内核的 mcp 段按传输方式（stdio / sse / http）字段不同，
 * 一旦壳子按自己理解的 schema 重建条目，就会把用户写好的其它字段悄悄抹掉，
 * 所以这里一律当「名称 + 一段原始 JSON」来处理。
 */
export function McpSettings({
  healthy,
  onRestart,
}: {
  healthy: boolean;
  onRestart: () => Promise<void>;
}) {
  const [items, setItems] = useState<McpServer[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [raw, setRaw] = useState(EXAMPLE_MCP);
  /** 正在改的是哪个已有条目；空串表示新建 */
  const [editing, setEditing] = useState<string | null>(null);

  const reload = useCallback(() => {
    mcpAdmin
      .list()
      .then((list) => {
        setItems(list);
        setErr(null);
      })
      .catch((e) => {
        setItems([]);
        setErr(String(e));
      });
  }, []);

  useEffect(() => reload(), [reload]);

  async function submit() {
    setBusy(true);
    setErr(null);
    setNote(null);
    try {
      setItems(await mcpAdmin.save(name, raw));
      setNote(`已保存 ${name.trim()}，重启内核后生效`);
      setEditing(null);
      setName("");
      setRaw(EXAMPLE_MCP);
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function drop(target: string) {
    setBusy(true);
    setErr(null);
    try {
      setItems(await mcpAdmin.remove(target));
      setNote(`已删除 ${target}，重启内核后生效`);
      if (editing === target) {
        setEditing(null);
        setName("");
        setRaw(EXAMPLE_MCP);
      }
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }

  function edit(s: McpServer) {
    setEditing(s.name);
    setName(s.name);
    setRaw(JSON.stringify(s.config, null, 2));
    setNote(null);
  }

  return (
    <>
      {healthy ? null : (
        <p className="hint">内核未运行，改动会在下次启动时生效。</p>
      )}

      {items === null ? (
        <p className="hint">读取中…</p>
      ) : !items.length ? (
        <p className="hint">还没有配置任何 MCP 服务器</p>
      ) : (
        <ul className="mcplist">
          {items.map((s) => (
            <li key={s.name} className={editing === s.name ? "on" : ""}>
              <div className="mcprow">
                <b>{s.name}</b>
                <span className="muted small">{mcpSummary(s.config)}</span>
                <span className="grow" />
                <button className="link" onClick={() => edit(s)} disabled={busy}>
                  编辑
                </button>
                <button className="link danger" onClick={() => void drop(s.name)} disabled={busy}>
                  删除
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <h3>{editing ? `编辑 ${editing}` : "新增服务器"}</h3>
      <input
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="服务器名，如 filesystem"
        spellCheck={false}
        disabled={!!editing}
      />
      <textarea
        className="mcpjson"
        value={raw}
        onChange={(e) => setRaw(e.target.value)}
        spellCheck={false}
        rows={10}
        aria-label="MCP 配置 JSON"
      />
      <div className="row">
        <button className="primary" onClick={() => void submit()} disabled={busy || !name.trim()}>
          {busy ? "保存中…" : "保存"}
        </button>
        {editing && (
          <button
            onClick={() => {
              setEditing(null);
              setName("");
              setRaw(EXAMPLE_MCP);
            }}
          >
            取消编辑
          </button>
        )}
        <span className="grow" />
        <button onClick={() => void onRestart()} disabled={!healthy}>
          重启内核使其生效
        </button>
      </div>
      {note && <p className="hint">{note}</p>}
      {err && <pre className="detail err">{err}</pre>}
    </>
  );
}
