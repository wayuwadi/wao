import Foundation
import Testing
@testable import WAO

struct PhoneBuildTests {
    @Test func formatsVersionWithCommit() {
        #expect(PhoneBuild.formatLabel(version: "0.9.2", build: "24", commit: "3de8b368") == "0.9.2 (24 · 3de8b368)")
        #expect(PhoneBuild.formatLabel(version: "0.9.2", build: "24", commit: "3de8b36") == "0.9.2 (24 · 3de8b36)")
        #expect(
            PhoneBuild.formatLabel(
                version: "0.9.2",
                build: "24",
                commit: "3DE8B368F9EBAC023ED47ECCE3FB31169D0A35B3"
            ) == "0.9.2 (24 · 3de8b368)"
        )
        let build = PhoneBuild(version: "0.9.2", build: "24", commit: "3de8b368")
        #expect(build?.label == "0.9.2 (24 · 3de8b368)")
        #expect(build?.commit == "3de8b368")
    }

    @Test func formatsVersionWithoutCommit() {
        #expect(PhoneBuild.formatLabel(version: "0.9.2", build: "24", commit: nil) == "0.9.2 (24)")
        #expect(PhoneBuild.formatLabel(version: "0.9.2", build: "24", commit: "") == "0.9.2 (24)")
        let build = PhoneBuild(version: "0.9.2", build: "24")
        #expect(build?.label == "0.9.2 (24)")
        #expect(build?.commit == nil)
    }

    @Test func trimsWhitespaceAndRejectsInvalidOrUnexpandedCommit() {
        #expect(PhoneBuild.formatLabel(version: "0.9.2", build: "24", commit: "  3DE8B368f9eb \n") == "0.9.2 (24 · 3de8b368)")
        #expect(PhoneBuild.formatLabel(version: "0.9.2", build: "24", commit: "   \t\n ") == "0.9.2 (24)")
        #expect(PhoneBuild.formatLabel(version: "0.9.2", build: "24", commit: "$(WAO_BUILD_COMMIT)") == "0.9.2 (24)")
        #expect(PhoneBuild.formatLabel(version: "0.9.2", build: "24", commit: "not-hex!") == "0.9.2 (24)")
        #expect(PhoneBuild.formatLabel(version: "0.9.2", build: "24", commit: "123456") == "0.9.2 (24)")
    }

    @Test func handlesBuildNumberFallbacksAndTrimming() {
        for invalid in [nil, "", "   ", "0", "-1", "abc"] as [String?] {
            #expect(PhoneBuild.formatLabel(version: "0.9.2", build: invalid, commit: "3de8b368") == "0.9.2 (3de8b368)")
            #expect(PhoneBuild.formatLabel(version: "0.9.2", build: invalid, commit: nil) == "0.9.2")
        }
        #expect(PhoneBuild.formatLabel(version: " 0.9.2 ", build: " 59 ", commit: "  3de8b368  ") == "0.9.2 (59 · 3de8b368)")
        #expect(PhoneBuild.formatLabel(version: nil, build: "59", commit: "3de8b368") == nil)
        #expect(PhoneBuild.formatLabel(version: "   ", build: "59", commit: "3de8b368") == nil)
        #expect(PhoneBuild.formatLabel(version: "$(MARKETING_VERSION)", build: "59", commit: "3de8b368") == nil)
        #expect(PhoneBuild.installedLabel(infoDictionary: nil) == "未知")
        #expect(PhoneBuild.installedLabel(infoDictionary: ["CFBundleShortVersionString": "   "]) == "未知")
    }

    @Test func parsesInfoDictionaryAndFormatsCopyableSummary() throws {
        let fullInfo: [String: Any] = [
            "CFBundleShortVersionString": "0.9.2",
            "CFBundleVersion": "59",
            PhoneBuild.commitInfoKey: "3DE8B368f9eb",
            PhoneBuild.dateInfoKey: " 12-24 11:20 "
        ]
        let parsed = try #require(PhoneBuild(infoDictionary: fullInfo))
        #expect(parsed.version == "0.9.2")
        #expect(parsed.number == 59)
        #expect(parsed.commit == "3de8b368")
        #expect(parsed.buildDate == "12-24 11:20")
        #expect(parsed.label == "0.9.2 (59 · 3de8b368)")
        #expect(parsed.copyableSummary == "WAO 0.9.2 (59 · 3de8b368) · 12-24 11:20")
        #expect(PhoneBuild.installedLabel(infoDictionary: fullInfo) == "0.9.2 (59 · 3de8b368)")
        #expect(PhoneBuild.installedBuildDate(infoDictionary: fullInfo) == "12-24 11:20")
        #expect(PhoneBuild.installedCopyableSummary(infoDictionary: fullInfo) == "WAO 0.9.2 (59 · 3de8b368) · 12-24 11:20")

        for emptyDate in ["$(WAO_BUILD_DATE)", "   \t\n "] {
            let noDateInfo: [String: Any] = [
                "CFBundleShortVersionString": "0.9.2",
                "CFBundleVersion": "59",
                PhoneBuild.commitInfoKey: "3de8b368",
                PhoneBuild.dateInfoKey: emptyDate
            ]
            let build = try #require(PhoneBuild(infoDictionary: noDateInfo))
            #expect(build.buildDate == nil)
            #expect(build.copyableSummary == "WAO 0.9.2 (59 · 3de8b368)")
            #expect(PhoneBuild.installedBuildDate(infoDictionary: noDateInfo) == nil)
        }

        let missingBuildInfo: [String: Any] = [
            "CFBundleShortVersionString": "0.9.2",
            PhoneBuild.commitInfoKey: "3de8b368"
        ]
        #expect(PhoneBuild(infoDictionary: missingBuildInfo) == nil)
        #expect(PhoneBuild.installedLabel(infoDictionary: missingBuildInfo) == "0.9.2 (3de8b368)")
        #expect(PhoneBuild.installedCopyableSummary(infoDictionary: missingBuildInfo) == "WAO 0.9.2 (3de8b368)")

        let nonNumericBuildInfo: [String: Any] = [
            "CFBundleShortVersionString": "0.9.2",
            "CFBundleVersion": "3de8b368"
        ]
        #expect(PhoneBuild(infoDictionary: nonNumericBuildInfo) == nil)
        #expect(PhoneBuild.installedLabel(infoDictionary: nonNumericBuildInfo) == "0.9.2")
        #expect(PhoneBuild.installedCopyableSummary(infoDictionary: nonNumericBuildInfo) == "WAO 0.9.2")
    }

    @Test func preservesVersionComparisonAndStrictValidation() throws {
        let installed = try #require(PhoneBuild(version: "0.9.2", build: "58", commit: "3de8b368"))
        #expect(PhoneBuild(version: "0.9.2", build: "59")?.isNewer(than: installed) == true)
        #expect(PhoneBuild(version: "0.9.2", build: "58")?.isNewer(than: installed) == false)
        #expect(PhoneBuild(version: "0.9.2", build: "58", commit: "abcdef12")?.isNewer(than: installed) == false)
        #expect(PhoneBuild(version: "0.9.2", build: "23")?.isNewer(than: installed) == false)
        #expect(PhoneBuild(version: "0.9.1", build: "99")?.isNewer(than: installed) == false)
        #expect(PhoneBuild(version: "0.10.0", build: "59")?.isNewer(than: installed) == true)

        #expect(PhoneBuild(version: "0.9.2", build: "3de8b368") == nil)
        #expect(PhoneBuild(version: "0.9.2", build: " 24 ") == nil)
        #expect(PhoneBuild(version: "0.9.2", build: "024") == nil)
        #expect(PhoneBuild(version: "0.9.2", build: "0") == nil)
        #expect(PhoneBuild(version: "0.9.2", build: "-1") == nil)
        #expect(PhoneBuild(version: "0.9", build: "24") == nil)
        #expect(PhoneBuild(version: "https://example.org", build: "24") == nil)
    }
}
