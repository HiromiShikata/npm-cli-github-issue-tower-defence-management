import type { InboundActivityRecord } from '../../entities/inboundMessage/InboundActivity';
import {
  isRealHostname,
  registrableDomainOf,
  senderRegistrableDomainOf,
} from './inboundActivityHostname';

export const ACTIVITY_WINDOW_BEFORE_MINUTES = 30;
export const ACTIVITY_WINDOW_AFTER_MINUTES = 1;
export const ACTIVITY_HOSTNAMES_SHOWN_MAX = 6;
export type InboundActivityCandidate = {
  issueUrl: string;
  title: string;
  hostnames: string[];
  hostnameTotal: number;
  connectedToSenderDomain: boolean;
};

export const activityCandidatesOf = (input: {
  receivedAtIso: string;
  senderAddress: string | null;
  ownDomains: readonly string[];
  records: readonly InboundActivityRecord[];
  titleByOpenIssueUrl: ReadonlyMap<string, string>;
}): InboundActivityCandidate[] => {
  const received = Date.parse(input.receivedAtIso);
  const since = received - ACTIVITY_WINDOW_BEFORE_MINUTES * 60000;
  const until = received + ACTIVITY_WINDOW_AFTER_MINUTES * 60000;
  const senderDomain = senderRegistrableDomainOf(input.senderAddress);
  const ownDomains = new Set(
    input.ownDomains.map((domain) => registrableDomainOf(domain)),
  );
  const byIssue = new Map<
    string,
    {
      records: InboundActivityRecord[];
      hostnames: string[];
      title: string;
    }
  >();
  for (const record of input.records) {
    const at = Date.parse(record.at);
    const title = input.titleByOpenIssueUrl.get(record.issueUrl);
    if (
      at < since ||
      at > until ||
      title === undefined ||
      !isRealHostname(record.host)
    )
      continue;
    const current = byIssue.get(record.issueUrl) ?? {
      records: [],
      hostnames: [],
      title,
    };
    current.records.push(record);
    const hostname = record.host.toLowerCase().replace(/\.$/, '');
    if (!current.hostnames.includes(hostname)) current.hostnames.push(hostname);
    byIssue.set(record.issueUrl, current);
  }
  const candidates = [...byIssue].map(([issueUrl, value]) => {
    const connected =
      senderDomain !== null &&
      !ownDomains.has(senderDomain) &&
      senderDomain !== 'gmail.com' &&
      senderDomain !== 'googlemail.com' &&
      value.hostnames.some(
        (host) => registrableDomainOf(host) === senderDomain,
      );
    const matchedHostnames = value.hostnames.filter(
      (host) => connected && registrableDomainOf(host) === senderDomain,
    );
    const otherHostnames = value.hostnames.filter(
      (host) => !connected || registrableDomainOf(host) !== senderDomain,
    );
    const hostnames = [...matchedHostnames, ...otherHostnames];
    return {
      issueUrl,
      title: value.title,
      hostnames: hostnames.slice(0, ACTIVITY_HOSTNAMES_SHOWN_MAX),
      hostnameTotal: value.hostnames.length,
      connectedToSenderDomain: connected,
      latestAt: Math.max(
        ...value.records.map((record) => Date.parse(record.at)),
      ),
    };
  });
  return candidates
    .sort(
      (a, b) =>
        Number(b.connectedToSenderDomain) - Number(a.connectedToSenderDomain) ||
        b.latestAt - a.latestAt ||
        a.issueUrl.localeCompare(b.issueUrl),
    )
    .map((candidate) => ({
      issueUrl: candidate.issueUrl,
      title: candidate.title,
      hostnames: candidate.hostnames,
      hostnameTotal: candidate.hostnameTotal,
      connectedToSenderDomain: candidate.connectedToSenderDomain,
    }));
};
