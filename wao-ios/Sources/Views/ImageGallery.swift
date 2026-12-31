import SwiftUI

struct ImageGallery<Page: View>: View {
    @GestureState private var slide: CGFloat = 0
    @State private var zoomed = false
    @State private var zoomScale: Double = ImageGalleryGestureMath.minZoomScale
    let count: Int
    @State var selection: Int
    @ViewBuilder let page: (Int, Bool) -> Page
    @Environment(\.dismiss) private var dismiss

    private var backdropOpacity: Double {
        ImageGalleryGestureMath.dismissBackdropOpacity(dragOffsetY: Double(slide))
    }

    private var previewScale: CGFloat {
        CGFloat(ImageGalleryGestureMath.dismissPreviewScale(dragOffsetY: Double(slide)))
    }

    private var chromeOpacity: Double {
        let drag = max(0, Double(slide))
        return max(0.0, 1.0 - drag / 140.0)
    }

    var body: some View {
        ZStack {
            Color.black.opacity(backdropOpacity)
                .ignoresSafeArea()
                .onTapGesture { dismiss() }

            TabView(selection: $selection) {
                ForEach(0..<count, id: \.self) { index in
                    page(index, index == selection)
                        .environment(\.galleryZoom, index == selection ? $zoomed : .constant(false))
                        .environment(\.galleryZoomScale, index == selection ? $zoomScale : .constant(1.0))
                        .tag(index)
                }
            }
            .tabViewStyle(.page(indexDisplayMode: .never))
            .offset(y: slide)
            .scaleEffect(previewScale)
            .onChange(of: selection) {
                zoomed = false
                zoomScale = ImageGalleryGestureMath.minZoomScale
            }
            .simultaneousGesture(
                DragGesture(minimumDistance: 12, coordinateSpace: .global)
                    .updating($slide) { drag, offset, _ in
                        let delta = drag.translation
                        if !zoomed && delta.height > abs(delta.width) * 1.4 {
                            offset = delta.height
                        }
                    }
                    .onEnded { drag in
                        let delta = drag.translation
                        if ImageGalleryGestureMath.shouldDismiss(
                            translationY: Double(delta.height),
                            translationX: Double(delta.width),
                            predictedEndY: Double(drag.predictedEndTranslation.height),
                            isZoomed: zoomed
                        ) {
                            dismiss()
                        }
                    }
            )

            VStack {
                HStack(spacing: 10) {
                    Button { dismiss() } label: {
                        Image(systemName: "xmark")
                            .font(.headline.weight(.semibold))
                            .frame(width: 40, height: 40)
                            .background(.black.opacity(0.48), in: Circle())
                            .overlay(Circle().strokeBorder(.white.opacity(0.18), lineWidth: 0.75))
                    }
                    .accessibilityLabel("关闭预览")
                    .accessibilityIdentifier("closePreview")

                    Spacer()

                    HStack(spacing: 6) {
                        Text("\(selection + 1) / \(count)")
                            .font(.subheadline.weight(.semibold).monospacedDigit())
                        if zoomed {
                            Text(String(format: "%.1fx", zoomScale))
                                .font(.caption.weight(.bold).monospacedDigit())
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(Color(red: 67/255, green: 88/255, blue: 214/255), in: Capsule())
                                .accessibilityIdentifier("galleryZoomBadge")
                        }
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .background(.black.opacity(0.48), in: Capsule())
                    .overlay(Capsule().strokeBorder(.white.opacity(0.16), lineWidth: 0.75))

                    Spacer()

                    Button { dismiss() } label: {
                        Image(systemName: "chevron.down")
                            .font(.headline.weight(.semibold))
                            .frame(width: 40, height: 40)
                            .background(.black.opacity(0.48), in: Circle())
                            .overlay(Circle().strokeBorder(.white.opacity(0.18), lineWidth: 0.75))
                    }
                    .accessibilityLabel("收起图片")
                    .accessibilityIdentifier("collapsePreview")
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .foregroundStyle(.white)
                .opacity(chromeOpacity)

                Spacer()
            }
        }
        .preferredColorScheme(.dark)
    }
}

private enum GalleryZoomKey: EnvironmentKey {
    static let defaultValue = Binding.constant(false)
}

private enum GalleryZoomScaleKey: EnvironmentKey {
    static let defaultValue = Binding.constant(1.0)
}

extension EnvironmentValues {
    var galleryZoom: Binding<Bool> {
        get { self[GalleryZoomKey.self] }
        set { self[GalleryZoomKey.self] = newValue }
    }
    var galleryZoomScale: Binding<Double> {
        get { self[GalleryZoomScaleKey.self] }
        set { self[GalleryZoomScaleKey.self] = newValue }
    }
}

struct ZoomImage: UIViewRepresentable {
    let image: UIImage
    var onSingleTap: (() -> Void)? = nil

    @Environment(\.dismiss) private var dismiss
    @Environment(\.galleryZoom) private var zoom
    @Environment(\.galleryZoomScale) private var zoomScaleBinding

    func makeUIView(context: Context) -> Canvas {
        Canvas(image: image) {
            if let onSingleTap { onSingleTap() } else { dismiss() }
        }
    }

    func updateUIView(_ view: Canvas, context: Context) {
        view.zoom = zoom
        view.zoomScaleBinding = zoomScaleBinding
        view.onTap = {
            if let onSingleTap { onSingleTap() } else { dismiss() }
        }
        if view.picture.image !== image {
            view.setZoomScale(CGFloat(ImageGalleryGestureMath.minZoomScale), animated: false)
            view.picture.image = image
            view.setNeedsLayout()
        }
    }

    final class Canvas: UIScrollView, UIScrollViewDelegate {
        var zoom = Binding.constant(false)
        var zoomScaleBinding = Binding.constant(1.0)
        let picture: UIImageView
        var onTap: () -> Void

        init(image: UIImage, close: @escaping () -> Void) {
            self.onTap = close
            picture = UIImageView(image: image)
            super.init(frame: .zero)
            picture.contentMode = .scaleAspectFit
            addSubview(picture)
            delegate = self
            minimumZoomScale = CGFloat(ImageGalleryGestureMath.minZoomScale)
            maximumZoomScale = CGFloat(ImageGalleryGestureMath.maxZoomScale)
            bouncesZoom = true
            decelerationRate = .fast
            showsVerticalScrollIndicator = false
            showsHorizontalScrollIndicator = false
            contentInsetAdjustmentBehavior = .never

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
            if zoomScale <= CGFloat(ImageGalleryGestureMath.minZoomScale) + 0.001,
               picture.frame.size != bounds.size {
                picture.frame = CGRect(origin: .zero, size: bounds.size)
                contentSize = bounds.size
            }
            updateContentInsetForCentering()
        }

        func viewForZooming(in scrollView: UIScrollView) -> UIView? { picture }

        func scrollViewDidZoom(_ scrollView: UIScrollView) {
            let scale = Double(zoomScale)
            zoom.wrappedValue = ImageGalleryGestureMath.isZoomed(scale: scale)
            zoomScaleBinding.wrappedValue = ImageGalleryGestureMath.clampedZoomScale(scale)
            updateContentInsetForCentering()
        }

        private func updateContentInsetForCentering() {
            let horizontal = max(0, (bounds.width - picture.frame.width) / 2)
            let vertical = max(0, (bounds.height - picture.frame.height) / 2)
            contentInset = UIEdgeInsets(top: vertical, left: horizontal, bottom: vertical, right: horizontal)
        }

        @objc private func closePreview() { onTap() }

        @objc private func toggleZoom(_ tap: UITapGestureRecognizer) {
            let target = ImageGalleryGestureMath.doubleTapTargetScale(currentScale: Double(zoomScale))
            if target <= ImageGalleryGestureMath.minZoomScale + 0.01 {
                setZoomScale(CGFloat(ImageGalleryGestureMath.minZoomScale), animated: true)
                return
            }
            let scale = CGFloat(target)
            let point = tap.location(in: picture)
            let width = bounds.width / scale
            let height = bounds.height / scale
            zoom(
                to: CGRect(
                    x: point.x - width / 2,
                    y: point.y - height / 2,
                    width: width,
                    height: height
                ),
                animated: true
            )
        }
    }
}
