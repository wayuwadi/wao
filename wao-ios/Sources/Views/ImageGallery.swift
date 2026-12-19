import SwiftUI

struct ImageGallery<Page: View>: View {
    @GestureState private var slide: CGFloat = 0
    @State private var zoomed = false
    let count: Int
    @State var selection: Int
    @ViewBuilder let page: (Int, Bool) -> Page
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
                .onTapGesture { dismiss() }
            TabView(selection: $selection) {
                ForEach(0..<count, id: \.self) { index in
                    page(index, index == selection)
                        .environment(\.galleryZoom, index == selection ? $zoomed : .constant(false))
                        .tag(index)
                }
            }.tabViewStyle(.page(indexDisplayMode: .never))
            .offset(y: slide)
            .scaleEffect(1 - min(slide / 1100, 0.22))
            .onChange(of: selection) { zoomed = false }
            .simultaneousGesture(DragGesture(minimumDistance: 12, coordinateSpace: .global)
                .updating($slide) { drag, offset, _ in
                    let delta = drag.translation
                    if !zoomed && delta.height > abs(delta.width) * 1.5 { offset = delta.height }
                }.onEnded { drag in
                    let delta = drag.translation
                    guard !zoomed, delta.height > abs(delta.width) * 1.5 else { return }
                    if delta.height > 72 || (delta.height > 30 && drag.predictedEndTranslation.height > 180) {
                        dismiss()
                    }
                })
            VStack {
                HStack {
                    Button { dismiss() } label: {
                        Image(systemName: "xmark").font(.headline).frame(width: 44, height: 44)
                            .background(.white.opacity(0.15), in: Circle())
                    }.accessibilityLabel("关闭预览").accessibilityIdentifier("closePreview")
                    Spacer()
                    Text("\(selection + 1) / \(count)").monospacedDigit()
                }
                Spacer()
                Button { dismiss() } label: {
                    Image(systemName: "chevron.down").font(.headline).frame(width: 68, height: 44)
                        .background(.ultraThinMaterial, in: Capsule())
                }.accessibilityLabel("收起图片").accessibilityIdentifier("collapsePreview")
            }.padding(.horizontal, 16).padding(.vertical, 8).foregroundStyle(.white)
        }.preferredColorScheme(.dark)
    }
}

private enum GalleryZoomKey: EnvironmentKey {
    static let defaultValue = Binding.constant(false)
}
extension EnvironmentValues {
    var galleryZoom: Binding<Bool> {
        get { self[GalleryZoomKey.self] }
        set { self[GalleryZoomKey.self] = newValue }
    }
}

struct ZoomImage: UIViewRepresentable {
    let image: UIImage
    var onSingleTap: (() -> Void)? = nil

    @Environment(\.dismiss) private var dismiss
    @Environment(\.galleryZoom) private var zoom
    func makeUIView(context: Context) -> Canvas {
        Canvas(image: image) {
            if let onSingleTap { onSingleTap() } else { dismiss() }
        }
    }
    func updateUIView(_ view: Canvas, context: Context) {
        view.zoom = zoom
        view.onTap = {
            if let onSingleTap { onSingleTap() } else { dismiss() }
        }
        if view.picture.image !== image {
            view.setZoomScale(1, animated: false)
            view.picture.image = image
            view.setNeedsLayout()
        }
    }

    final class Canvas: UIScrollView, UIScrollViewDelegate {
        var zoom = Binding.constant(false)
        func scrollViewDidZoom(_ scrollView: UIScrollView) { zoom.wrappedValue = zoomScale > 1.01 }
        let picture: UIImageView
        var onTap: () -> Void
        init(image: UIImage, close: @escaping () -> Void) {
            self.onTap = close
            picture = UIImageView(image: image)
            super.init(frame: .zero)
            picture.contentMode = .scaleAspectFit
            addSubview(picture)
            delegate = self
            maximumZoomScale = 5
            showsVerticalScrollIndicator = false
            showsHorizontalScrollIndicator = false
            let tap = UITapGestureRecognizer(target: self, action: #selector(toggleZoom(_:)))
            tap.numberOfTapsRequired = 2
            addGestureRecognizer(tap)
            let single = UITapGestureRecognizer(target: self, action: #selector(closePreview))
            single.require(toFail: tap)
            addGestureRecognizer(single)
        }
        required init?(coder: NSCoder) { nil }
        override func layoutSubviews() {
            super.layoutSubviews()
            if zoomScale == 1 && picture.frame.size != bounds.size {
                picture.frame = CGRect(origin: .zero, size: bounds.size)
                contentSize = bounds.size
            }
        }
        func viewForZooming(in scrollView: UIScrollView) -> UIView? { picture }
        @objc private func closePreview() { onTap() }
        @objc private func toggleZoom(_ tap: UITapGestureRecognizer) {
            guard zoomScale == 1 else { setZoomScale(1, animated: true); return }
            let point = tap.location(in: picture)
            let width = bounds.width / 3, height = bounds.height / 3
            zoom(to: CGRect(x: point.x - width / 2, y: point.y - height / 2, width: width, height: height), animated: true)
        }
    }
}
