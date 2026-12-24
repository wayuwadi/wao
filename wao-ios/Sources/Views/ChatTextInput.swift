import SwiftUI

// Keep the same native text storage and first responder across sends and inbox refreshes.
struct ChatTextInput: UIViewRepresentable {
    @Binding var text: String
    @Binding var focused: Bool
    @Binding var composing: Bool
    @Binding var caretUTF16: Int
    @Binding var requestedCaretUTF16: Int?
    let locked: Bool

    init(
        text: Binding<String>,
        focused: Binding<Bool>,
        composing: Binding<Bool>,
        caretUTF16: Binding<Int> = .constant(0),
        requestedCaretUTF16: Binding<Int?> = .constant(nil),
        locked: Bool
    ) {
        _text = text
        _focused = focused
        _composing = composing
        _caretUTF16 = caretUTF16
        _requestedCaretUTF16 = requestedCaretUTF16
        self.locked = locked
    }

    @MainActor final class Coordinator: NSObject, UITextViewDelegate {
        var parent: ChatTextInput
        weak var editor: UITextView?
        private var pendingFocus: Bool?
        init(_ parent: ChatTextInput) {
            self.parent = parent
            super.init()
            NotificationCenter.default.addObserver(self, selector: #selector(suspendEditing),
                                                    name: UIApplication.willResignActiveNotification, object: nil)
        }

        // Apply first-responder transitions outside SwiftUI's AttributeGraph update pass.
        // Calling become/resignFirstResponder synchronously inside updateUIView lets UIKit
        // keyboard tracking re-enter ViewGraph rendering and deadlock AG::Graph on iOS 27.
        func syncFocus(_ wantFocus: Bool, on view: UITextView) {
            let active = UIApplication.shared.applicationState == .active
            let shouldBecome = wantFocus && !view.isFirstResponder && active
            let shouldResign = !wantFocus && view.isFirstResponder
            guard shouldBecome || shouldResign else {
                pendingFocus = nil
                return
            }
            guard pendingFocus != wantFocus else { return }
            pendingFocus = wantFocus
            DispatchQueue.main.async { [weak self, weak view] in
                guard let self, let view, self.pendingFocus == wantFocus else { return }
                self.pendingFocus = nil
                guard self.parent.focused == wantFocus else { return }
                if wantFocus {
                    if !view.isFirstResponder && UIApplication.shared.applicationState == .active && view.window != nil {
                        view.becomeFirstResponder()
                    }
                } else if view.isFirstResponder {
                    view.resignFirstResponder()
                }
            }
        }

        // End the keyboard session before suspension. A marked range belongs to that
        // session and cannot safely be continued after returning from Home.
        @objc func suspendEditing() {
            guard let view = editor else { return }
            finishComposition(view)
            if parent.focused { parent.focused = false }
            if view.isFirstResponder { view.resignFirstResponder() }
        }

        private func finishComposition(_ view: UITextView) {
            guard parent.composing || view.markedTextRange != nil else { return }
            view.unmarkText()
            textViewDidChange(view)
        }

        func textViewDidBeginEditing(_ view: UITextView) {
            if !parent.focused { parent.focused = true }
        }
        func textViewDidEndEditing(_ view: UITextView) {
            if parent.focused { parent.focused = false }
            finishComposition(view)
        }

        func textView(_ view: UITextView, shouldChangeTextIn range: NSRange, replacementText: String) -> Bool {
            !parent.locked
        }

        func textViewDidChange(_ view: UITextView) {
            view.invalidateIntrinsicContentSize()
            let marked = view.markedTextRange != nil
            if parent.composing != marked { parent.composing = marked }
            if !marked && !parent.locked && parent.text != view.text { parent.text = view.text }
            if !marked && view.selectedRange.location != NSNotFound {
                if parent.caretUTF16 != view.selectedRange.location {
                    parent.caretUTF16 = view.selectedRange.location
                }
                view.scrollRangeToVisible(view.selectedRange)
            }
        }

        func textViewDidChangeSelection(_ view: UITextView) {
            // Some keyboards only send a selection callback when committing a candidate.
            if parent.composing && view.markedTextRange == nil {
                textViewDidChange(view)
                return
            }
            if view.markedTextRange == nil, view.selectedRange.location != NSNotFound,
               parent.caretUTF16 != view.selectedRange.location {
                parent.caretUTF16 = view.selectedRange.location
            }
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.font = .preferredFont(forTextStyle: .body)
        view.adjustsFontForContentSizeCategory = true
        view.backgroundColor = .clear
        view.textContainerInset = UIEdgeInsets(top: 1, left: 12, bottom: 1, right: 12)
        view.textContainer.lineFragmentPadding = 0
        view.accessibilityIdentifier = "message"
        view.accessibilityLabel = "发消息"
        context.coordinator.editor = view
        view.delegate = context.coordinator
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        context.coordinator.parent = self
        if view.markedTextRange == nil && !composing && view.text != text {
            view.text = text
            let targetCaret = requestedCaretUTF16.map { min(max(0, $0), text.utf16.count) } ?? text.utf16.count
            view.selectedRange = NSRange(location: targetCaret, length: 0)
            view.invalidateIntrinsicContentSize()
            view.scrollRangeToVisible(view.selectedRange)
            if requestedCaretUTF16 != nil {
                DispatchQueue.main.async {
                    if requestedCaretUTF16 != nil {
                        requestedCaretUTF16 = nil
                    }
                    if caretUTF16 != targetCaret {
                        caretUTF16 = targetCaret
                    }
                }
            }
        }
        context.coordinator.syncFocus(focused, on: view)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        guard let width = proposal.width, width > 0 else { return nil }
        let natural = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height
        let font = uiView.font ?? .preferredFont(forTextStyle: .body)
        let line = font.lineHeight + font.leading
        let limit = ceil(line * 6 + uiView.textContainerInset.top + uiView.textContainerInset.bottom)
        return CGSize(width: width, height: min(limit, max(24, ceil(natural))))
    }
}
