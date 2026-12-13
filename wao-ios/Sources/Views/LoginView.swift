import SwiftUI

extension Color {
    static let wao = Color(uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 132/255, green: 150/255, blue: 1, alpha: 1)
            : UIColor(red: 67/255, green: 88/255, blue: 214/255, alpha: 1)
    })
}

struct LoginView: View {
    @ObservedObject var session: SessionStore
    @State private var email = ""
    @State private var password = ""
    @FocusState private var editingPassword: Bool

    var body: some View {
        GeometryReader { bounds in
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    VStack(alignment: .leading, spacing: 6) {
                        Image("Mark").resizable().frame(width: 68, height: 68).padding(.leading, -6)
                        Text("登录 WAO").font(.largeTitle.bold())
                        Text("继续对话，随手记下灵感。").foregroundStyle(.secondary)
                    }
                    VStack(spacing: 12) {
                        TextField("邮箱", text: $email)
                            .textContentType(.username).keyboardType(.emailAddress)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                            .submitLabel(.next).onSubmit { editingPassword = true }
                            .accessibilityIdentifier("email")
                            .padding().background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 14))
                        SecureField("密码", text: $password)
                            .textContentType(.password).focused($editingPassword)
                            .submitLabel(.go).onSubmit(login).accessibilityIdentifier("password")
                            .padding().background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 14))
                    }
                    if let message = session.errorMessage { ErrorBanner(message: message) }
                    Button(action: login) {
                        Group {
                            if session.isSubmitting { ProgressView() }
                            else { Text("登录").fontWeight(.semibold) }
                        }.frame(maxWidth: .infinity, minHeight: 40)
                    }
                    .buttonStyle(.borderedProminent).accessibilityIdentifier("login")
                    .disabled(session.isSubmitting || email.trimmed.isEmpty || password.isEmpty)
                    Label("使用与 Mac 相同的 WAO 账号", systemImage: "lock.shield")
                        .font(.footnote).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity)
                }
                .padding(28).frame(maxWidth: 480).frame(minHeight: bounds.size.height)
            }.scrollDismissesKeyboard(.interactively)
        }
    }
    private func login() {
        Task { await session.login(email: email, password: password) }
    }
}
