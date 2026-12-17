import { useCallback, useEffect, useState } from "react";
import { MODEL_KEY } from "../../constants";
import {
  api,
  customProviders,
  kernelBusy,
  normalizeProviders,
  reloadInstance,
  type CustomProvider,
} from "../../kernelApi";
import { ChipSelect } from "../ChipSelect";

/**
 * 内核配置里第三方模型的窗口缺省值。
 * 当接口和规格库都没有命中时才按 128K 兜底，界面会明确标出「兜底」提示用户核对。
 */
const DEFAULT_CONTEXT = 128000;

type ModelSource = "api" | "ollama" | "inferred" | "default";

type ModelRow = {
  id: string;
  name: string;
  context: string;
  output: string;
  reasoning: boolean;
  source?: ModelSource;
};

type ModelForm = {
  preset: string;
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  models: ModelRow[];
};

/** 常见的 OpenAI 兼容端点，只带地址，模型一律靠拉取或手填，不替用户猜模型 ID */
const PRESETS: { id: string; label: string; baseUrl: string }[] = [
  { id: "custom", label: "自定义", baseUrl: "" },
  { id: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1" },
  { id: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1" },
  { id: "zhipu", label: "智谱 GLM", baseUrl: "https://open.bigmodel.cn/api/paas/v4" },
  { id: "moonshot", label: "Moonshot Kimi", baseUrl: "https://api.moonshot.cn/v1" },
  { id: "dashscope", label: "阿里云百炼", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1" },
  { id: "openrouter", label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1" },
];

const SOURCE_LABEL: Record<ModelSource, string> = {
  api: "接口",
  ollama: "Ollama",
  inferred: "推断",
  default: "兜底",
};

const blankRow = (): ModelRow => ({ id: "", name: "", context: "", output: "", reasoning: false });

const blankForm = (): ModelForm => ({
  preset: "custom",
  id: "",
  name: "",
  baseUrl: "",
  apiKey: "",
  models: [blankRow()],
});

/** 编辑已有提供商：密钥不回传，留空即沿用配置里的原值 */
function formOf(p: CustomProvider): ModelForm {
  return {
    preset: PRESETS.find((x) => x.baseUrl === p.baseUrl)?.id ?? "custom",
    id: p.id,
    name: p.name === p.id ? "" : p.name,
    baseUrl: p.baseUrl,
    apiKey: "",
    models: p.models.map((m) => ({
      id: m.id,
      name: m.name === m.id ? "" : m.name,
      context: m.context ? String(m.context) : "",
      output: m.output ? String(m.output) : "",
      reasoning: m.reasoning,
    })),
  };
}

type LiveProviders = ReturnType<typeof normalizeProviders>;

/** 一次模型配置操作；models 是这次想在内核里见到的模型清单，移除提供商时为空 */
type ModelOp = { id: string; kind: "save" | "remove"; models: { id: string; context: number }[] };

/** 还没同步进内核的那次操作；why 决定收尾给「重载内核」还是「重启内核」 */
type PendingOp = ModelOp & { why: "sync" | "boot" };

function modelGap(op: ModelOp, live: LiveProviders) {
  const got = live.models.filter((m) => m.providerID === op.id);
  const wantIds = new Set(op.models.map((m) => m.id));
  const gotIds = new Set(got.map((m) => m.modelID));
  const stale = got.filter((m) => !wantIds.has(m.modelID)).map((m) => m.modelID);
  const missing = op.models.filter((m) => !gotIds.has(m.id)).map((m) => m.id);
  const edited = op.models
    .filter((m) => {
      const g = got.find((x) => x.modelID === m.id);
      return g != null && typeof g.context === "number" && g.context !== m.context;
    })
    .map((m) => m.id);
  return { stale, missing, edited };
}

function gapText(g: ReturnType<typeof modelGap>) {
  const list = (ids: string[]) =>
    ids.slice(0, 3).join("、") + (ids.length > 3 ? ` 等 ${ids.length} 个` : "");
  const bits: string[] = [];
  if (g.stale.length) bits.push(`已删除的 ${list(g.stale)} 还挂在列表里`);
  if (g.missing.length) bits.push(`新增的 ${list(g.missing)} 还没装载`);
  if (g.edited.length) bits.push(`${list(g.edited)} 的参数改动没生效`);
  return bits.join("；");
}

function notice(op: ModelOp, how: "off" | "busy" | "boot" | "ok" | "err", detail?: string) {
  const wrote = op.kind === "save" ? "已写入内核配置" : `已移除「${op.id}」`;
  if (how === "off") return `${wrote}；内核没在跑，下次启动内核时生效`;
  if (how === "busy") return `${wrote}；有会话正在出活，先等它空闲再点「重载内核」`;
  if (how === "boot")
    return `${wrote}；${detail ?? "内核的模型列表还没对上"}。重载只能补新模型，删掉和改过的要重启内核才会刷新`;
  if (how === "ok")
    return op.kind === "save" ? `${wrote}，模型列表已经对上，下拉框现在就能选` : wrote;
  return `${wrote}；内核同步失败：${detail ?? "未知错误"}`;
}

export function ModelSettings({
  dir,
  healthy,
  port,
  onRestart,
  onModelChange,
}: {
  dir: string | null;
  healthy: boolean;
  port: number | null;
  onRestart: () => Promise<void>;
  onModelChange: () => void;
}) {
  const [custom, setCustom] = useState<CustomProvider[] | null>(null);
  const [live, setLive] = useState<LiveProviders>({ models: [], default: null });
  const [form, setForm] = useState<ModelForm | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingOp | null>(null);
  const [working, setWorking] = useState(false);
  const [bulkCtx, setBulkCtx] = useState("");

  const reload = useCallback(
    () =>
      customProviders
        .list()
        .then(setCustom)
        .catch((e) => {
          setCustom([]);
          setErr(String(e));
        }),
    [],
  );

  useEffect(() => {
    void reload();
  }, [reload]);

  const fetchLive = useCallback(
    () =>
      !healthy || !dir
        ? Promise.resolve({ models: [], default: null } as LiveProviders)
        : api<any>("GET", "/provider", undefined, dir).then(normalizeProviders),
    [healthy, dir],
  );

  useEffect(() => {
    fetchLive()
      .then(setLive)
      .catch(() => setLive({ models: [], default: null }));
  }, [fetchLive, port]);

  function applyPreset(id: string) {
    const p = PRESETS.find((x) => x.id === id);
    if (!p) return;
    setForm((f) => (f ? { ...f, preset: id, baseUrl: f.baseUrl || p.baseUrl } : f));
  }

  function setRow(i: number, patch: Partial<ModelRow>) {
    setForm((f) =>
      f ? { ...f, models: f.models.map((r, j) => (j === i ? { ...r, ...patch } : r)) } : f,
    );
  }

  function applyBulkContext() {
    const n = Math.floor(Number(bulkCtx));
    if (!Number.isFinite(n) || n <= 0) return;
    setForm((f) =>
      f
        ? {
            ...f,
            models: f.models.map((r) => ({
              ...r,
              context: String(n),
              output: r.output || String(Math.min(16384, Math.max(1024, Math.floor(n / 4)))),
            })),
          }
        : f,
    );
  }

  async function syncKernel(op: ModelOp) {
    setPending(null);
    if (!healthy || !dir) {
      setNote(notice(op, "off"));
      return;
    }
    try {
      if (await kernelBusy(dir).catch(() => false)) {
        setPending({ ...op, why: "sync" });
        setNote(notice(op, "busy"));
        return;
      }
      await reloadInstance(dir);
      await new Promise((r) => setTimeout(r, 600));
      const next = await fetchLive();
      setLive(next);
      onModelChange();
      const gap = modelGap(op, next);
      if (gap.stale.length || gap.missing.length || gap.edited.length) {
        setPending({ ...op, why: "boot" });
        setNote(notice(op, "boot", gapText(gap)));
      } else {
        setNote(notice(op, "ok"));
      }
    } catch (e) {
      setPending({ ...op, why: "sync" });
      setNote(notice(op, "err", String(e)));
    }
  }

  async function retry() {
    if (!pending) return;
    const op: ModelOp = { id: pending.id, kind: pending.kind, models: pending.models };
    setWorking(true);
    try {
      if (pending.why === "boot") await onRestart();
      await syncKernel(op);
    } finally {
      setWorking(false);
    }
  }

  async function submit() {
    if (!form) return;
    setErr(null);
    setNote(null);
    const draft = {
      id: form.id.trim(),
      name: form.name.trim() || undefined,
      baseUrl: form.baseUrl.trim(),
      apiKey: form.apiKey.trim() || undefined,
      models: form.models
        .filter((m) => m.id.trim())
        .map((m) => ({
          id: m.id.trim(),
          name: m.name.trim() || undefined,
          context: Number(m.context) || 0,
          output: Number(m.output) || 0,
          reasoning: m.reasoning,
        })),
    };
    setWorking(true);
    try {
      setCustom(await customProviders.save(draft));
      setForm(null);
      await syncKernel({
        id: draft.id,
        kind: "save",
        models: draft.models.map((m) => ({ id: m.id, context: m.context })),
      });
    } catch (e) {
      setErr(String(e));
    }
    setWorking(false);
  }

  async function drop(id: string) {
    setErr(null);
    setWorking(true);
    try {
      setCustom(await customProviders.remove(id));
      if (form?.id === id) setForm(null);
      await syncKernel({ id, kind: "remove", models: [] });
    } catch (e) {
      setErr(String(e));
    }
    setWorking(false);
  }

  /** 用提供商自己的 /models + 规格库/Ollama 探测真实上下文窗口 */
  async function pull(targetForm?: ModelForm) {
    const cur = targetForm ?? form;
    if (!cur) return;
    setErr(null);
    setNote(null);
    if (!cur.baseUrl.trim()) {
      setErr("先填服务地址");
      return;
    }
    setWorking(true);
    try {
      const ids = await customProviders.fetchModels(
        cur.baseUrl.trim(),
        cur.apiKey.trim(),
        cur.id.trim() || undefined,
      );
      if (!ids.length) {
        setErr("对方没有返回模型，改成手动填");
      } else {
        const nextRows: ModelRow[] = ids.map((m) => {
          const ctx = m.context ?? DEFAULT_CONTEXT;
          const out = m.output ?? Math.min(16384, Math.max(1024, Math.floor(ctx / 4)));
          const source: ModelSource = m.source ?? (m.context ? "api" : "default");
          return {
            id: m.id,
            name: m.name ?? "",
            context: String(ctx),
            output: String(out),
            reasoning: Boolean(m.reasoning),
            source,
          };
        });
        setForm({ ...cur, models: nextRows });
        const counts = {
          api: nextRows.filter((r) => r.source === "api").length,
          ollama: nextRows.filter((r) => r.source === "ollama").length,
          inferred: nextRows.filter((r) => r.source === "inferred").length,
          default: nextRows.filter((r) => r.source === "default").length,
        };
        const parts: string[] = [];
        if (counts.api) parts.push(`${counts.api} 个来自接口返回`);
        if (counts.ollama) parts.push(`${counts.ollama} 个来自 Ollama 探测`);
        if (counts.inferred) parts.push(`${counts.inferred} 个按模型规格库推断`);
        if (counts.default) parts.push(`${counts.default} 个未识别按 ${DEFAULT_CONTEXT / 1024}K 兜底`);
        setNote(`拉取 ${ids.length} 个模型：${parts.join("，")}`);
      }
    } catch (e) {
      setErr(`拉取失败：${e}`);
    }
    setWorking(false);
  }

  const keyOf = (m: { providerID: string; modelID: string }) => `${m.providerID}/${m.modelID}`;
  const current = keyOf(
    live.models.find((m) => keyOf(m) === localStorage.getItem(MODEL_KEY)) ??
      live.default ??
      live.models[0] ?? { providerID: "", modelID: "" },
  );

  return (
    <>
      <h3>当前可用模型</h3>
      {!healthy ? (
        <p className="hint">内核未运行，读不到实际列表。</p>
      ) : !live.models.length ? (
        <p className="hint">内核没有返回模型。</p>
      ) : (
        <ul className="cap models">
          {(() => {
            const rowOf = (m: (typeof live.models)[number]) => {
              const key = keyOf(m);
              return (
                <li key={key} className={key === current ? "on" : ""}>
                  <b>{m.name}</b>
                  <span>
                    {m.context ? `${Math.round(m.context / 1024)}K` : ""}
                  </span>
                  {key === current && <em className="tag">当前</em>}
                </li>
              );
            };
            const out: ReturnType<typeof rowOf>[] = [];
            live.models.filter((m) => !m.custom).forEach((m) => out.push(rowOf(m)));
            const customModels = live.models.filter((m) => m.custom);
            const ids: string[] = [];
            for (const m of customModels) if (!ids.includes(m.providerID)) ids.push(m.providerID);
            const groups = ids.map((id) => customModels.filter((m) => m.providerID === id));
            groups.forEach((list, pi) => {
              if (pi === 0) out.push(<li className="grp" key="grp-custom">自定义</li>);
              out.push(<li className="grp sub" key={`grp-${list[0].providerID}`}>{list[0].providerName}</li>);
              list.forEach((m) => out.push(rowOf(m)));
            });
            return out;
          })()}
        </ul>
      )}

      <h3>接入第三方模型</h3>
      <p className="hint">
        加模型、删掉整家提供商，保存后自动重载实例就生效；新接一家提供商、删掉或改动内核启动时就带着的模型，需要重启内核。
      </p>
      {custom && custom.length > 0 && (
        <ul className="cap managed">
          {custom.map((p) => (
            <li key={p.id}>
              <b>{p.name}</b>
              <span title={p.baseUrl}>
                {p.id} · {p.models.length} 个模型 ·{" "}
                {p.keyMask ?? "未填密钥"} · {p.baseUrl}
              </span>
              <button
                className="link"
                disabled={working}
                title="重新探测接口和模型规格库，更新真实上下文窗口"
                onClick={() => {
                  const f = formOf(p);
                  setForm(f);
                  void pull(f);
                }}
              >
                探测
              </button>
              <button
                className="ico-btn"
                disabled={working}
                title="编辑"
                aria-label={`编辑 ${p.id}`}
                onClick={() => {
                  setErr(null);
                  setForm(formOf(p));
                }}
              >
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path
                    d="M11.2 2.6l2.2 2.2L5.6 12.6 2.8 13.2l.6-2.8z"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
              <button
                className="ico-btn"
                disabled={working}
                title="移除：会从配置文件里删掉这一项，密钥也一起没了"
                aria-label={`移除 ${p.id}`}
                onClick={() => void drop(p.id)}
              >
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path
                    d="M3.4 4.8h9.2M6.3 4.8V3.3h3.4v1.5M4.9 4.8l.5 7.9h5.2l.5-7.9M6.7 6.9v3.7M9.3 6.9v3.7"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            </li>
          ))}
        </ul>
      )}
      {!form && (
        <div className="row">
          <button
            onClick={() => {
              setErr(null);
              setForm(blankForm());
            }}
          >
            添加提供商
          </button>
        </div>
      )}

      {form && (
        <div className="mform">
          <div className="row">
            <ChipSelect
              value={form.preset}
              options={PRESETS.map((p) => ({ value: p.id, label: p.label }))}
              placeholder="预设"
              title="常见服务商的地址"
              onChange={applyPreset}
            />
            <input
              value={form.id}
              onChange={(e) => setForm({ ...form, id: e.target.value })}
              placeholder="标识，如 openai"
              spellCheck={false}
            />
            <input
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="显示名，如 OpenAI"
              spellCheck={false}
            />
          </div>
          <div className="row">
            <input
              value={form.baseUrl}
              onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
              placeholder="服务地址，如 https://api.openai.com/v1"
              spellCheck={false}
            />
            <button onClick={() => void pull()} disabled={working}>
              {working ? "探测中…" : "拉取并探测"}
            </button>
          </div>
          <div className="row">
            <input
              type="password"
              value={form.apiKey}
              onChange={(e) => setForm({ ...form, apiKey: e.target.value })}
              placeholder="API Key（编辑时留空则沿用已保存密钥）"
              spellCheck={false}
              autoComplete="off"
            />
          </div>
          <div className="row">
            <input
              value={bulkCtx}
              onChange={(e) => setBulkCtx(e.target.value)}
              placeholder="例如 1000000"
              inputMode="numeric"
              style={{ flex: "0 0 150px" }}
              title="把同一个上下文窗口写到下面所有模型"
            />
            <button onClick={applyBulkContext} disabled={!bulkCtx.trim()}>
              应用到所有模型
            </button>
            <span className="hint" style={{ margin: 0 }}>
              填小了内核会提前压缩；1M 窗口填 1000000
            </span>
          </div>
          <div className="mhead">
            <span>模型 ID</span>
            <span>显示名</span>
            <span title="上下文窗口 token 数">上下文</span>
            <span title="最大输出 token 数">最大输出</span>
            <span title="是否支持思考模式">思考</span>
            <span />
          </div>
          {form.models.map((row, i) => (
            <div className="mrow" key={i}>
              <input
                value={row.id}
                onChange={(e) => setRow(i, { id: e.target.value })}
                placeholder="gpt-4o-mini"
                spellCheck={false}
              />
              <input
                value={row.name}
                onChange={(e) => setRow(i, { name: e.target.value })}
                placeholder={row.source ? SOURCE_LABEL[row.source] : "可选"}
                spellCheck={false}
              />
              <input
                value={row.context}
                onChange={(e) => setRow(i, { context: e.target.value })}
                placeholder="128000"
                inputMode="numeric"
              />
              <input
                value={row.output}
                onChange={(e) => setRow(i, { output: e.target.value })}
                placeholder="16384"
                inputMode="numeric"
              />
              <input
                className="chk"
                type="checkbox"
                checked={row.reasoning}
                onChange={(e) => setRow(i, { reasoning: e.target.checked })}
              />
              <button
                className="ico-btn"
                disabled={form.models.length === 1}
                title="删掉这一行"
                aria-label="删掉这一行"
                onClick={() => setForm({ ...form, models: form.models.filter((_, j) => j !== i) })}
              >
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path
                    d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            </div>
          ))}
          <div className="row mfoot">
            <button
              className="ico-btn"
              title="增加一个模型"
              aria-label="增加一个模型"
              onClick={() => setForm({ ...form, models: [...form.models, blankRow()] })}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path
                  d="M8 3.4v9.2M3.4 8h9.2"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </svg>
            </button>
            <span className="grow" />
            <button
              className="ico-btn primary"
              onClick={() => void submit()}
              disabled={working}
              title={working ? "保存中…" : "保存"}
              aria-label="保存模型配置"
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path
                  d="M3.2 8.4l3.2 3.2 6.4-7"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
            <button
              className="ico-btn"
              onClick={() => setForm(null)}
              disabled={working}
              title="取消"
              aria-label="取消编辑"
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path
                  d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </div>
        </div>
      )}

      {note && <p className="hint">{note}</p>}
      {pending && (
        <div className="row">
          <button onClick={() => void retry()} disabled={working}>
            {pending.why === "boot" ? "重启内核使配置生效" : "重载内核"}
          </button>
        </div>
      )}
      {err && <pre className="detail err">{err}</pre>}
    </>
  );
}
