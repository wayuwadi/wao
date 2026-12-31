// @vitest-environment jsdom
import { defineComponent, h, nextTick, onMounted, ref } from "vue";
import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import LookupWindowHost from "./LookupWindowHost.vue";
import {
  CLIPBOARD_NOTICE_ATTR,
  CLIPBOARD_PREFILL_NOTICE,
  shouldShowClipboardPrefillNotice,
  type LookupInputPayload,
} from "./lookupClipboard";

function createStubLookupWindow(onQuery: (term: string) => void) {
  return defineComponent({
    name: "StubLookupWindow",
    props: {
      read: { type: Function, required: true },
      close: { type: Function, required: true },
      pin: { type: Function, required: true },
      openPanel: { type: Function, default: undefined },
      initialPinned: { type: Boolean, default: false },
    },
    setup(props, { expose }) {
      const editor = ref<HTMLTextAreaElement | null>(null);
      const text = ref("");
      const error = ref("");
      const ready = ref(false);
      const query = ref("");
      let original = "";

      function submit() {
        const trimmed = text.value.trim();
        if (!trimmed || text.value.length > 4000) return;
        query.value = trimmed;
        onQuery(trimmed);
      }

      function back() {
        query.value = "";
        void nextTick(() => editor.value?.focus());
      }

      expose({
        upgradeDraft: () => (!query.value && text.value !== original ? text.value : ""),
      });

      onMounted(async () => {
        const result = (await props.read()) as LookupInputPayload;
        original = result.text.trim();
        text.value = result.draft || original;
        if (result.draft) {
          error.value = "已恢复升级前的输入。";
        } else if (result.action && original) {
          submit();
        } else if (!result.permission) {
          error.value =
            "如需读取选区，请在「系统设置 → 隐私与安全性 → 辅助功能」允许 WAO。也可直接粘贴。";
        } else if (!text.value) {
          error.value = "未取得可用选区，请粘贴要查的文字。";
        }
        ready.value = true;
        await nextTick();
        editor.value?.focus();
      });

      return () =>
        h("main", { class: "window" }, [
          !query.value
            ? h("div", { class: "compose-shell" }, [
                h("div", { class: "compose" }, [
                  error.value ? h("p", { class: "notice" }, error.value) : null,
                  h(
                    "form",
                    {
                      class: "compose-form",
                      onSubmit: (e: Event) => {
                        e.preventDefault();
                        submit();
                      },
                    },
                    [
                      h("textarea", {
                        ref: editor,
                        disabled: !ready.value,
                        value: text.value,
                        "aria-label": "待查文字",
                        onInput: (e: Event) => {
                          text.value = (e.target as HTMLTextAreaElement).value;
                        },
                        onKeydown: (e: KeyboardEvent) => {
                          if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
                            e.preventDefault();
                            submit();
                          }
                        },
                      }),
                      h(
                        "button",
                        {
                          type: "submit",
                          class: "submit-btn",
                          disabled: !text.value.trim() || text.value.length > 4000,
                        },
                        "查询 ↵",
                      ),
                    ],
                  ),
                ]),
              ])
            : h("div", { class: "lookup-card" }, [
                h("span", { class: "query-text" }, query.value),
                h("button", { type: "button", class: "back-btn", onClick: back }, "继续查词"),
              ]),
        ]);
    },
  });
}

async function flushUi() {
  await Promise.resolve();
  await nextTick();
  await Promise.resolve();
  await nextTick();
}

describe("shouldShowClipboardPrefillNotice", () => {
  it("仅在有权限、命中剪贴板自动填入、无草稿且无直接动作时返回 true", () => {
    expect(
      shouldShowClipboardPrefillNotice({
        permission: true,
        text: "ephemeral",
        clipboardPrefill: true,
      }),
    ).toBe(true);
    expect(
      shouldShowClipboardPrefillNotice({
        permission: true,
        text: "state-of-the-art",
        clipboardPrefill: true,
      }),
    ).toBe(true);
    expect(
      shouldShowClipboardPrefillNotice({
        permission: true,
        text: "break the ice",
        clipboardPrefill: true,
      }),
    ).toBe(true);

    expect(
      shouldShowClipboardPrefillNotice({
        permission: true,
        text: "selected phrase",
      }),
    ).toBe(false);
    expect(
      shouldShowClipboardPrefillNotice({
        permission: true,
        text: "",
      }),
    ).toBe(false);
    expect(
      shouldShowClipboardPrefillNotice({
        permission: true,
        text: "   ",
        clipboardPrefill: true,
      }),
    ).toBe(false);
    expect(
      shouldShowClipboardPrefillNotice({
        permission: false,
        text: "ephemeral",
        clipboardPrefill: true,
      }),
    ).toBe(false);
    expect(
      shouldShowClipboardPrefillNotice({
        permission: true,
        text: "ephemeral",
        draft: "saved draft",
        clipboardPrefill: true,
      }),
    ).toBe(false);
    expect(
      shouldShowClipboardPrefillNotice({
        permission: true,
        text: "ephemeral",
        action: "translate",
        clipboardPrefill: true,
      }),
    ).toBe(false);
    expect(shouldShowClipboardPrefillNotice(null)).toBe(false);
  });
});

describe("LookupWindowHost clipboard prefill", () => {
  it("无选区命中剪贴板英文词时自动填入输入框、聚焦、展示克制提示且不自动外发请求，按回车立即查询", async () => {
    const onQuery = vi.fn();
    const wrapper = mount(LookupWindowHost, {
      attachTo: document.body,
      props: {
        lookupComponent: createStubLookupWindow(onQuery),
        read: async () => ({
          permission: true,
          text: "don't",
          clipboardPrefill: true,
        }),
        close: async () => {},
        pin: async () => {},
        initialPinned: true,
      },
    });

    try {
      await flushUi();

      const textarea = wrapper.get("textarea").element as HTMLTextAreaElement;
      const submitBtn = wrapper.get("button.submit-btn").element as HTMLButtonElement;
      const compose = wrapper.get(".compose").element as HTMLElement;
      const notice = wrapper.find(`[${CLIPBOARD_NOTICE_ATTR}]`);

      expect(textarea.value).toBe("don't");
      expect(document.activeElement).toBe(textarea);
      expect(submitBtn.disabled).toBe(false);
      expect(onQuery).not.toHaveBeenCalled();

      expect(notice.exists()).toBe(true);
      expect(notice.text()).toBe(CLIPBOARD_PREFILL_NOTICE);
      expect(compose.firstElementChild).toBe(notice.element);

      // 按回车触发查询并切换至结果卡片，同时清理剪贴板提示
      await wrapper.get("textarea").trigger("keydown", { key: "Enter" });
      await flushUi();

      expect(onQuery).toHaveBeenCalledExactlyOnceWith("don't");
      expect(wrapper.find(".query-text").text()).toBe("don't");
      expect(wrapper.find(`[${CLIPBOARD_NOTICE_ATTR}]`).exists()).toBe(false);

      // 返回继续查词后不再残留旧剪贴板提示
      await wrapper.get("button.back-btn").trigger("click");
      await flushUi();
      expect(wrapper.find(`[${CLIPBOARD_NOTICE_ATTR}]`).exists()).toBe(false);
    } finally {
      wrapper.unmount();
    }
  });

  it("无选区未命中剪贴板时保持原空态提示与禁用查询按钮", async () => {
    const onQuery = vi.fn();
    const wrapper = mount(LookupWindowHost, {
      attachTo: document.body,
      props: {
        lookupComponent: createStubLookupWindow(onQuery),
        read: async () => ({
          permission: true,
          text: "",
        }),
        close: async () => {},
        pin: async () => {},
        initialPinned: true,
      },
    });

    try {
      await flushUi();

      expect((wrapper.get("textarea").element as HTMLTextAreaElement).value).toBe("");
      expect((wrapper.get("button.submit-btn").element as HTMLButtonElement).disabled).toBe(true);
      expect(wrapper.find(`[${CLIPBOARD_NOTICE_ATTR}]`).exists()).toBe(false);
      expect(wrapper.get(".notice").text()).toBe("未取得可用选区，请粘贴要查的文字。");
      expect(onQuery).not.toHaveBeenCalled();
    } finally {
      wrapper.unmount();
    }
  });

  it("有选区优先展示选区内容，不显示剪贴板提示，并正确透传 upgradeDraft", async () => {
    const onQuery = vi.fn();
    const wrapper = mount(LookupWindowHost, {
      attachTo: document.body,
      props: {
        lookupComponent: createStubLookupWindow(onQuery),
        read: async () => ({
          permission: true,
          text: "selected phrase",
        }),
        close: async () => {},
        pin: async () => {},
        initialPinned: true,
      },
    });

    try {
      await flushUi();

      expect((wrapper.get("textarea").element as HTMLTextAreaElement).value).toBe("selected phrase");
      expect(wrapper.find(`[${CLIPBOARD_NOTICE_ATTR}]`).exists()).toBe(false);
      expect(wrapper.find(".notice").exists()).toBe(false);
      expect(wrapper.vm.upgradeDraft()).toBe("");

      await wrapper.get("textarea").setValue("edited phrase");
      expect(wrapper.vm.upgradeDraft()).toBe("edited phrase");
    } finally {
      wrapper.unmount();
    }
  });

  it("恢复升级前草稿时优先显示草稿与原恢复提示，不叠加剪贴板提示", async () => {
    const onQuery = vi.fn();
    const wrapper = mount(LookupWindowHost, {
      attachTo: document.body,
      props: {
        lookupComponent: createStubLookupWindow(onQuery),
        read: async () => ({
          permission: true,
          text: "ephemeral",
          draft: "my unsaved draft",
          clipboardPrefill: true,
        }),
        close: async () => {},
        pin: async () => {},
        initialPinned: true,
      },
    });

    try {
      await flushUi();

      expect((wrapper.get("textarea").element as HTMLTextAreaElement).value).toBe("my unsaved draft");
      expect(wrapper.find(`[${CLIPBOARD_NOTICE_ATTR}]`).exists()).toBe(false);
      expect(wrapper.get(".notice").text()).toBe("已恢复升级前的输入。");
    } finally {
      wrapper.unmount();
    }
  });
});
