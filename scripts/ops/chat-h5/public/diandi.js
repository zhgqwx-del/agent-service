function initializeDrinkRecord(config, api) {
  if (!/^[a-f0-9]{64}$/.test(config.recordScope ?? "")) return;
  const node = id => document.getElementById("diandi-" + id);
  const dialog = node("dialog"), form = node("form"), amount = node("amount"), choice = node("request-feedback");
  const history = node("history"), query = node("history-query");
  const resultPanel = node("result"), stateText = node("save-state"), savedAmount = node("saved-amount");
  const feedback = node("feedback"), retry = node("retry"), refresh = node("refresh"), next = node("new");
  const storageKey = "agent-service.chat-h5.drink." + config.recordScope;
  const operationId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  let operation, result, busy = false, timer, polls = 0;
  let viewGeneration = 0, requestGeneration, refreshQueued = false;
  try {
    const previous = JSON.parse(sessionStorage.getItem(storageKey));
    if (operationId.test(previous?.id ?? "")) operation = previous;
  } catch { /* A new save will verify writable storage before submitting. */ }

  function persist(value) {
    sessionStorage.setItem(storageKey, JSON.stringify(value ?? null));
    operation = value;
  }

  function render() {
    form.hidden = Boolean(operation);
    resultPanel.hidden = !operation;
    stateText.textContent = result ? "已保存" : busy ? "正在保存…" : "保存结果待确认";
    savedAmount.textContent = result ? result.record.amount + " mL" : "";
    resultPanel.dataset.saved = String(Boolean(result));
    const status = result?.feedback?.status;
    feedback.textContent = status === "completed" ? result.feedback.text
      : status === "failed" ? "反馈失败" : status === "pending" ? "反馈生成中"
      : result && !status ? busy ? "正在查回反馈…" : "暂时无法查回反馈" : "";
    feedback.hidden = !feedback.textContent;
    refresh.hidden = Boolean(status && status !== "pending");
    retry.hidden = !operation?.body || Boolean(result && status !== "pending");
    next.hidden = !result;
    refresh.disabled = retry.disabled = next.disabled = busy;
  }

  const visible = () => dialog.open && !document.hidden;

  function discardCompletedFeedback() {
    if (result?.feedback?.status === "completed") result = { ...result, feedback: undefined };
  }

  async function request(write = false) {
    if (!operation || busy || write && !operation.body) return;
    clearTimeout(timer);
    busy = true;
    requestGeneration = viewGeneration;
    if (!write) discardCompletedFeedback();
    render();
    try {
      const received = await api("/api/diandi/drinks/" + operation.id, write ? { method: "POST", body: operation.body } : {});
      if (received?.receipt?.status !== "committed" || typeof received.record?.amount !== "string"
        || !["skipped", "pending", "completed", "failed"].includes(received.feedback?.status)) return;
      result = received;
      if (!visible() || requestGeneration !== viewGeneration) discardCompletedFeedback();
      if (received.feedback.status !== "pending" && operation.body) {
        // A terminal result needs only the operation key for future read-back.
        try { persist({ id: operation.id }); } catch { /* The original request is still safe to replay. */ }
      }
    } catch { /* Keep the original operation and any already observed committed result. */ }
    finally {
      busy = false;
      render();
      if (visible() && refreshQueued) {
        refreshQueued = false;
        await request();
      } else if (visible() && result?.feedback?.status === "pending" && polls++ < 30) timer = setTimeout(request, 1200);
    }
  }

  function pauseReadback() {
    clearTimeout(timer);
    viewGeneration++;
    refreshQueued = false;
    discardCompletedFeedback();
    render();
  }

  function resumeReadback() {
    if (!operation || !visible() || ["skipped", "failed"].includes(result?.feedback?.status)) return;
    if (busy) {
      refreshQueued = requestGeneration !== viewGeneration;
      return;
    }
    return request();
  }

  function updateHistoryField() {
    history.hidden = query.disabled = !choice.checked;
  }

  function formError(message) {
    node("form-error").textContent = message;
    node("form-error").hidden = !message;
  }

  node("open").hidden = false;
  node("open").addEventListener("click", () => {
    pauseReadback();
    dialog.showModal();
    polls = 0;
    return resumeReadback();
  });
  node("close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => { if (!dialog.open) pauseReadback(); });
  document.addEventListener("visibilitychange", () => document.hidden ? pauseReadback() : resumeReadback());
  window.addEventListener("pagehide", pauseReadback);
  window.addEventListener("pageshow", event => { if (event.persisted) return resumeReadback(); });
  choice.addEventListener("change", updateHistoryField);

  form.addEventListener("submit", event => {
    event.preventDefault();
    if (operation || busy) return;
    const value = String(Number(amount.value));
    if (!/^\d{1,8}(?:\.\d{1,3})?$/.test(value) || Number(value) <= 0 || Number(value) > 10_000_000) {
      formError("请输入有效的饮水量。");
      return;
    }
    const historyQuery = choice.checked ? query.value.trim() : "";
    if (new TextEncoder().encode(historyQuery).byteLength > 4096) {
      formError("历史饮水问题最多 4096 字节，请缩短后再保存。");
      return;
    }
    formError("");
    try {
      persist({ id: crypto.randomUUID(), body: {
        amount: value, occurred_at: new Date().toISOString(),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", requested: choice.checked,
        ...(historyQuery ? { history_query: historyQuery } : {}),
      } });
    } catch { formError("暂时无法保留本次操作。请允许标签页存储后重试。"); return; }
    query.value = "";
    return request(true);
  });
  refresh.addEventListener("click", () => { polls = 0; return request(); });
  retry.addEventListener("click", () => { polls = 0; return request(true); });
  next.addEventListener("click", () => {
    if (busy) return;
    try { persist(undefined); } catch { return; }
    clearTimeout(timer);
    polls = 0;
    result = undefined;
    amount.value = "";
    choice.checked = false;
    updateHistoryField();
    render();
    amount.focus();
  });
  updateHistoryField();
  render();
  if (operation) void request();
}
