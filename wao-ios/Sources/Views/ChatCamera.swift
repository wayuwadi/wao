import SwiftUI

enum CameraProblem: String, Identifiable {
    case unavailable, denied
    var id: String { rawValue }
    var alert: Alert {
        switch self {
        case .unavailable:
            return Alert(title: Text("相机不可用"), message: Text("可以点相册按钮选择照片。"),
                         dismissButton: .default(Text("知道了")))
        case .denied:
            return Alert(title: Text("未允许使用相机"), message: Text("请在设置中允许 WAO 使用相机，或从相册选择照片。"),
                         primaryButton: .default(Text("去设置")) {
                             if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                         }, secondaryButton: .cancel(Text("取消")))
        }
    }
}

struct ChatCamera: UIViewControllerRepresentable {
    let finish: (UIImage?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(finish: finish) }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.cameraCaptureMode = .photo
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ picker: UIImagePickerController, context: Context) {}

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let finish: (UIImage?) -> Void
        init(finish: @escaping (UIImage?) -> Void) { self.finish = finish }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { finish(nil) }
        func imagePickerController(_ picker: UIImagePickerController,
                                   didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            finish(info[.originalImage] as? UIImage)
        }
    }

    // Use ImageIO for library images so a 48 MP source is never drawn at full size.
    nonisolated static func jpeg(_ bytes: Data) async throws -> Data {
        let image = try await ChatPictures.decode(bytes, edge: 1920)
        return try encode(image)
    }

    nonisolated static func jpeg(_ image: UIImage) async throws -> Data {
        guard let resized = await image.byPreparingThumbnail(ofSize: CGSize(width: 1920, height: 1920)) else {
            throw APIError.server("无法读取图片")
        }
        return try encode(resized)
    }

    nonisolated private static func encode(_ image: UIImage) throws -> Data {
        guard var jpeg = image.jpegData(compressionQuality: 0.79) else { throw APIError.invalidResponse }
        if jpeg.count > 900 * 1024, let smaller = image.jpegData(compressionQuality: 0.66) {
            jpeg = smaller
        }
        guard jpeg.count <= 20 * 1024 * 1024 else { throw APIError.server("图片过大") }
        return jpeg
    }
}
