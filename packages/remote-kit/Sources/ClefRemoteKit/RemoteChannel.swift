import Foundation
import Network

extension FixedWidthInteger {
  var bytes: Data { withUnsafeBytes(of: bigEndian) { Data($0) } }
}
extension Data {
  func number<T: FixedWidthInteger>(_ offset: Int) -> T {
    withUnsafeBytes { T(bigEndian: $0.loadUnaligned(fromByteOffset: offset, as: T.self)) }
  }
}
public enum RemoteFrame {
  public static func length(_ header: Data, established: Bool) throws -> Int {
    guard header.count == 4 else { throw RemoteError.invalid }
    let n: UInt32 = header.number(0)
    guard n > 0, n <= (established ? 1_048_576 : 1024) else { throw RemoteError.invalid }
    return Int(n)
  }
  public static func frame(_ data: Data, established: Bool) throws -> Data {
    guard let size = UInt32(exactly: data.count) else { throw RemoteError.invalid }
    _ = try length(size.bytes, established: established)
    return size.bytes + data
  }
  public static func relay(_ payload: Data, priority: UInt8, session: Data) throws -> Data {
    guard priority < 2, session.count == 16, !payload.isEmpty else { throw RemoteError.invalid }
    return Data([priority]) + session + payload
  }
  public static func split(_ data: Data) throws -> (UInt8, Data, Data) {
    guard data.count > 17, let p = data.first, p < 2 else { throw RemoteError.invalid }
    return (p, Data(data.dropFirst().prefix(16)), Data(data.dropFirst(17)))
  }
}
extension NWConnection {
  public func readFrame(established: Bool, then: @escaping (Data?) -> Void) {
    receive(minimumIncompleteLength: 4, maximumLength: 4) { header, _, _, _ in
      guard let header, let n = try? RemoteFrame.length(header, established: established) else {
        return then(nil)
      }
      self.receive(minimumIncompleteLength: n, maximumLength: n) { data, _, _, _ in
        then(data?.count == n ? data : nil)
      }
    }
  }
  public func writeFrame(_ data: Data, established: Bool, close: Bool = false) {
    guard let frame = try? RemoteFrame.frame(data, established: established) else {
      return cancel()
    }
    send(
      content: frame,
      completion: .contentProcessed { err in if err != nil || close { self.cancel() } })
  }
}
