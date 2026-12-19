import Foundation
import Network

extension Error {
    var isNetworkError: Bool {
        if let urlError = self as? URLError {
            switch urlError.code {
            case .notConnectedToInternet, .networkConnectionLost, .timedOut,
                 .cannotFindHost, .cannotConnectToHost, .dnsLookupFailed,
                 .dataNotAllowed, .internationalRoamingOff, .callIsActive,
                 .cannotLoadFromNetwork:
                return true
            default:
                return false
            }
        }
        let nsError = self as NSError
        if nsError.domain == NSURLErrorDomain {
            switch URLError.Code(rawValue: nsError.code) {
            case .notConnectedToInternet, .networkConnectionLost, .timedOut,
                 .cannotFindHost, .cannotConnectToHost, .dnsLookupFailed,
                 .dataNotAllowed, .internationalRoamingOff, .callIsActive,
                 .cannotLoadFromNetwork:
                return true
            default:
                return false
            }
        }
        return false
    }
}

@MainActor
final class NetworkMonitor: ObservableObject {
    @Published private(set) var isOnline: Bool
    @Published private(set) var reconnectCount: Int = 0
    private var monitor: NWPathMonitor?

    init(initialOnline: Bool? = nil) {
        if let initialOnline {
            self.isOnline = initialOnline
            return
        }
        #if DEBUG && targetEnvironment(simulator)
        if ProcessInfo.processInfo.arguments.contains("-fixture") {
            self.isOnline = !ProcessInfo.processInfo.arguments.contains("-offlineAll")
            return
        }
        #endif
        self.isOnline = true
        let pathMonitor = NWPathMonitor()
        let queue = DispatchQueue(label: "cn.wayuwa.wao.network")
        pathMonitor.pathUpdateHandler = { [weak self] path in
            let satisfied = path.status == .satisfied
            Task { @MainActor in
                self?.setOnline(satisfied)
            }
        }
        self.monitor = pathMonitor
        pathMonitor.start(queue: queue)
    }

    func setOnline(_ online: Bool) {
        guard isOnline != online else { return }
        let reconnected = !isOnline && online
        isOnline = online
        if reconnected {
            reconnectCount += 1
        }
    }

    deinit {
        monitor?.cancel()
    }
}
