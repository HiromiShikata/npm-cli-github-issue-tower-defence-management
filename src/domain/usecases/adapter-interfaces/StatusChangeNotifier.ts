export interface StatusChangeNotifier {
  notifyStatusChanged: (issueUrl: string) => Promise<void>;
}
