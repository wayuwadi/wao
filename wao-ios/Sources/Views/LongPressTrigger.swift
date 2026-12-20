import SwiftUI
import UIKit

/// Non-intrusive long-press bridge attached behind a chat bubble.
/// Installs its recognizer on the enclosing UIScrollView so inner links,
/// images, and cards continue receiving taps and scroll pans stay smooth.
struct BubbleLongPressTrigger: UIViewRepresentable {
    let enabled: Bool
    let onLongPress: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(enabled: enabled, onLongPress: onLongPress)
    }

    func makeUIView(context: Context) -> AnchorView {
        let view = AnchorView()
        view.backgroundColor = .clear
        view.isUserInteractionEnabled = false
        view.coordinator = context.coordinator
        context.coordinator.anchorView = view
        return view
    }

    func updateUIView(_ uiView: AnchorView, context: Context) {
        context.coordinator.enabled = enabled
        context.coordinator.onLongPress = onLongPress
        context.coordinator.anchorView = uiView
        context.coordinator.ensureAttached()
    }

    static func dismantleUIView(_ uiView: AnchorView, coordinator: Coordinator) {
        coordinator.detach()
        uiView.coordinator = nil
    }

    final class AnchorView: UIView {
        weak var coordinator: Coordinator?

        override func didMoveToSuperview() {
            super.didMoveToSuperview()
            if superview == nil {
                coordinator?.detach()
            } else {
                coordinator?.ensureAttached()
            }
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window == nil {
                coordinator?.detach()
            } else {
                coordinator?.ensureAttached()
            }
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var enabled: Bool
        var onLongPress: () -> Void
        weak var anchorView: AnchorView?
        private weak var hostView: UIView?
        private var recognizer: UILongPressGestureRecognizer?

        init(enabled: Bool, onLongPress: @escaping () -> Void) {
            self.enabled = enabled
            self.onLongPress = onLongPress
        }

        func ensureAttached() {
            guard let anchor = anchorView, anchor.window != nil else {
                detach()
                return
            }
            let target = findHostView(startingFrom: anchor)
            guard let target else { return }
            if hostView === target, recognizer != nil {
                return
            }
            detach()
            let gesture = UILongPressGestureRecognizer(target: self, action: #selector(handleLongPress(_:)))
            gesture.minimumPressDuration = 0.45
            gesture.allowableMovement = 10
            gesture.cancelsTouchesInView = true
            gesture.delaysTouchesBegan = false
            gesture.delegate = self
            target.addGestureRecognizer(gesture)
            hostView = target
            recognizer = gesture
        }

        func detach() {
            if let recognizer, let hostView {
                hostView.removeGestureRecognizer(recognizer)
            }
            recognizer = nil
            hostView = nil
        }

        private func findHostView(startingFrom view: UIView) -> UIView? {
            var current = view.superview
            while let candidate = current {
                if candidate is UIScrollView {
                    return candidate
                }
                current = candidate.superview
            }
            return view.superview
        }

        @objc private func handleLongPress(_ gesture: UILongPressGestureRecognizer) {
            guard enabled, gesture.state == .began else { return }
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            onLongPress()
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            guard enabled,
                  let anchor = anchorView,
                  anchor.window != nil,
                  !anchor.isHidden,
                  anchor.alpha > 0.01 else {
                return false
            }
            let point = touch.location(in: anchor)
            return anchor.bounds.insetBy(dx: -2, dy: -2).contains(point)
        }

        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard enabled else { return false }
            if let scroll = hostView as? UIScrollView, scroll.isDragging || scroll.isDecelerating {
                return false
            }
            return true
        }

        func gestureRecognizer(
            _ gestureRecognizer: UIGestureRecognizer,
            shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
        ) -> Bool {
            if otherGestureRecognizer is UIPanGestureRecognizer {
                return true
            }
            return false
        }
    }
}
