import Foundation
import CryptoKit

actor MediaDiskCache {
    private let directory: URL
    private let maxBytes: Int64
    private let maxFileBytes: Int64 = 20 * 1024 * 1024
    private var writeCount = 0

    init(directory: URL, maxBytes: Int64 = 120 * 1024 * 1024) {
        self.directory = directory
        self.maxBytes = maxBytes
    }

    private func fileURL(for key: String) -> URL {
        let digest = SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
        return directory.appending(path: digest)
    }

    private func prepareDirectory() throws {
        let fm = FileManager.default
        if !fm.fileExists(atPath: directory.path) {
            try fm.createDirectory(at: directory, withIntermediateDirectories: true)
        }
        var url = directory
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try url.setResourceValues(values)
    }

    func read(_ key: String) -> Data? {
        var url = fileURL(for: key)
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        guard let data = try? Data(contentsOf: url, options: .mappedIfSafe), !data.isEmpty else { return nil }
        if let modified = (try? url.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate,
           Date.now.timeIntervalSince(modified) > 3600 {
            var values = URLResourceValues()
            values.contentModificationDate = .now
            try? url.setResourceValues(values)
        }
        return data
    }

    func write(_ data: Data, for key: String) {
        let size = Int64(data.count)
        guard size > 0 && size <= maxFileBytes else { return }
        do {
            try prepareDirectory()
            let url = fileURL(for: key)
            #if os(iOS)
            try data.write(to: url, options: [.atomic, .completeFileProtection])
            #else
            try data.write(to: url, options: [.atomic])
            #endif
            writeCount += 1
            if writeCount >= 16 || size > 512 * 1024 {
                writeCount = 0
                trimIfNeeded()
            }
        } catch {
            // Disk cache is best-effort; never block display or fail network calls.
        }
    }

    func totalBytes() -> Int64 {
        let fm = FileManager.default
        guard let files = try? fm.contentsOfDirectory(
            at: directory,
            includingPropertiesForKeys: [.fileSizeKey],
            options: [.skipsHiddenFiles]
        ) else { return 0 }
        return files.reduce(0) { sum, url in
            sum + Int64((try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
        }
    }

    func removeAll() throws {
        let fm = FileManager.default
        if fm.fileExists(atPath: directory.path) {
            try fm.removeItem(at: directory)
        }
        writeCount = 0
    }

    private func trimIfNeeded() {
        let fm = FileManager.default
        guard let files = try? fm.contentsOfDirectory(
            at: directory,
            includingPropertiesForKeys: [.fileSizeKey, .contentModificationDateKey],
            options: [.skipsHiddenFiles]
        ) else { return }
        struct Entry { let url: URL; let size: Int64; let modified: Date }
        var entries: [Entry] = []
        var total: Int64 = 0
        for url in files {
            let values = try? url.resourceValues(forKeys: [.fileSizeKey, .contentModificationDateKey])
            let size = Int64(values?.fileSize ?? 0)
            let modified = values?.contentModificationDate ?? .distantPast
            entries.append(Entry(url: url, size: size, modified: modified))
            total += size
        }
        guard total > maxBytes else { return }
        let target = maxBytes * 80 / 100
        entries.sort { $0.modified < $1.modified }
        for entry in entries {
            guard total > target else { break }
            if (try? fm.removeItem(at: entry.url)) != nil {
                total -= entry.size
            }
        }
    }
}
