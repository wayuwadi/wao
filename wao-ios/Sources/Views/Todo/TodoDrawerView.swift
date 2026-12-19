import SwiftUI

struct TodoDrawerView: View {
    let selected: TodoListDestination
    let smartCounts: [TodoSmartList: Int]
    let projects: [TodoProject]
    let projectCounts: [String: Int]
    let onSelect: (TodoListDestination) -> Void
    let onClose: () -> Void

    @State private var dragOffset: CGFloat = 0

    var body: some View {
        GeometryReader { proxy in
            let drawerWidth = min(proxy.size.width * 0.80, 310)
            ZStack(alignment: .leading) {
                Color.black.opacity(0.36)
                    .ignoresSafeArea()
                    .onTapGesture { onClose() }
                    .accessibilityLabel("关闭清单抽屉")

                VStack(alignment: .leading, spacing: 0) {
                    HStack(alignment: .center) {
                        Text("清单")
                            .font(.title3.weight(.bold))
                            .foregroundStyle(.primary)
                        Spacer()
                        Button(action: onClose) {
                            Image(systemName: "xmark")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(.secondary)
                                .frame(width: 30, height: 30)
                                .background(TodoTheme.chipBackground, in: Circle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("关闭抽屉")
                    }
                    .padding(.horizontal, 18)
                    .padding(.top, 16)
                    .padding(.bottom, 12)

                    ScrollView {
                        VStack(alignment: .leading, spacing: 6) {
                            ForEach(TodoSmartList.allCases) { item in
                                drawerRow(
                                    title: item.rawValue,
                                    count: smartCounts[item] ?? 0,
                                    isSelected: selected == .smart(item),
                                    accessibilityId: "smartList-\(item.rawValue)"
                                ) {
                                    Image(systemName: item.symbol)
                                        .font(.system(size: 16, weight: .medium))
                                        .foregroundStyle(TodoTheme.smartListColor(item))
                                        .frame(width: 24)
                                } action: {
                                    TodoHaptics.selection()
                                    onSelect(.smart(item))
                                }
                            }

                            Divider()
                                .padding(.vertical, 8)
                                .padding(.horizontal, 12)

                            HStack {
                                Text("项目清单")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(.secondary)
                                Spacer()
                                if !projects.isEmpty {
                                    Text("\(projects.count)")
                                        .font(.caption2.monospacedDigit())
                                        .foregroundStyle(.tertiary)
                                }
                            }
                            .padding(.horizontal, 16)
                            .padding(.bottom, 4)

                            if projects.isEmpty {
                                Text("暂无项目清单")
                                    .font(.footnote)
                                    .foregroundStyle(.tertiary)
                                    .padding(.horizontal, 16)
                                    .padding(.vertical, 8)
                            } else {
                                ForEach(projects) { project in
                                    let destination = TodoListDestination.project(id: project.id, name: project.name)
                                    drawerRow(
                                        title: project.name,
                                        count: projectCounts[project.id] ?? 0,
                                        isSelected: selected == destination,
                                        accessibilityId: "projectList-\(project.id)"
                                    ) {
                                        Circle()
                                            .fill(TodoTheme.projectColor(for: project.id))
                                            .frame(width: 10, height: 10)
                                            .frame(width: 24)
                                    } action: {
                                        TodoHaptics.selection()
                                        onSelect(destination)
                                    }
                                }
                            }
                        }
                        .padding(.horizontal, 10)
                        .padding(.bottom, 40)
                    }
                }
                .frame(width: drawerWidth)
                .frame(maxHeight: .infinity)
                .background(TodoTheme.cardBackground)
                .shadow(color: Color.black.opacity(0.18), radius: 18, x: 4, y: 0)
                .offset(x: min(0, dragOffset))
                .gesture(
                    DragGesture(minimumDistance: 12)
                        .onChanged { value in
                            if value.translation.width < 0 {
                                dragOffset = value.translation.width
                            }
                        }
                        .onEnded { value in
                            if value.translation.width < -70 || value.predictedEndTranslation.width < -140 {
                                onClose()
                            }
                            withAnimation(.spring(response: 0.25, dampingFraction: 0.85)) {
                                dragOffset = 0
                            }
                        }
                )
            }
        }
    }

    private func drawerRow<Icon: View>(
        title: String,
        count: Int,
        isSelected: Bool,
        accessibilityId: String,
        @ViewBuilder icon: () -> Icon,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 12) {
                icon()
                Text(title)
                    .font(.subheadline.weight(isSelected ? .semibold : .regular))
                    .foregroundStyle(isSelected ? Color.wao : .primary)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if count > 0 {
                    Text("\(count)")
                        .font(.caption.monospacedDigit().weight(.medium))
                        .foregroundStyle(isSelected ? Color.wao : .secondary)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(
                            (isSelected ? Color.wao.opacity(0.14) : TodoTheme.chipBackground),
                            in: Capsule()
                        )
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .background(
                RoundedRectangle(cornerRadius: 11, style: .continuous)
                    .fill(isSelected ? Color.wao.opacity(0.11) : Color.clear)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(accessibilityId)
    }
}
