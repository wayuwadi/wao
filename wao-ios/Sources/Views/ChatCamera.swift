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

    static func jpeg(_ image: UIImage) async throws -> Data {
        guard let resized = await image.byPreparingThumbnail(ofSize: CGSize(width: 2400, height: 2400)),
              let jpeg = resized.jpegData(compressionQuality: 0.86), jpeg.count <= 20 * 1024 * 1024 else {
            throw APIError.server("无法读取图片或图片过大")
        }
        return jpeg
    }
}
