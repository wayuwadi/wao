import SwiftUI

struct ImageGallery<Page: View>: View {
    let count: Int
    @State var selection: Int
    @ViewBuilder let page: (Int, Bool) -> Page
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            TabView(selection: $selection) {
                ForEach(0..<count, id: \.self) { index in
                    page(index, index == selection).tag(index)
                }
            }.tabViewStyle(.page(indexDisplayMode: .never))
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
            }.padding(.horizontal, 16).padding(.vertical, 8).foregroundStyle(.white)
        }.preferredColorScheme(.dark)
    }
}

struct ZoomImage: UIViewRepresentable {
    let image: UIImage

    @Environment(\.dismiss) private var dismiss
    func makeUIView(context: Context) -> Canvas { Canvas(image: image) { dismiss() } }
    func updateUIView(_ view: Canvas, context: Context) {
        if view.picture.image !== image { view.picture.image = image }
    }

    final class Canvas: UIScrollView, UIScrollViewDelegate {
        let picture: UIImageView
        let close: () -> Void
        init(image: UIImage, close: @escaping () -> Void) {
            self.close = close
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
            let down = UISwipeGestureRecognizer(target: self, action: #selector(swipeDown))
            down.direction = .down
            addGestureRecognizer(down)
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
        @objc private func closePreview() { close() }
        @objc private func swipeDown() { if zoomScale == 1 { close() } }
        @objc private func toggleZoom(_ tap: UITapGestureRecognizer) {
            guard zoomScale == 1 else { setZoomScale(1, animated: true); return }
            let point = tap.location(in: picture)
            let width = bounds.width / 3, height = bounds.height / 3
            zoom(to: CGRect(x: point.x - width / 2, y: point.y - height / 2, width: width, height: height), animated: true)
        }
    }
}
