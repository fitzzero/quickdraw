// A channel whose contract has no `requires` and whose service says nothing about
// `access`: any user may send to it, and the server warns.

import type { UpgradeApp } from "../app";
import {
  contractName,
  contractsOf,
  definedIn,
  type Member,
  type Service,
  servicesOf,
} from "../code/services";
import { onEveryPath, type Option, optionIn, setTo, textOf } from "../code/values";
import type { UpgradeNote } from "../notes";

/** Whether the contract says what a sender must hold, or that no server takes the message. */
function isGuarded(app: UpgradeApp, channel: Member): boolean {
  const byHost = textOf(app, setTo(optionIn(app, channel, "serve"))) === "host";
  return byHost || onEveryPath(optionIn(app, channel, "requires")).state === "there";
}

/** Whether `service` names an `access` for the channel, which says that this is on purpose. */
function acceptedBy(app: UpgradeApp, service: Service, channel: string): Option["state"] {
  const { members, hidden } = definedIn(app, service.call, "channels");
  const own = members.find(({ name }) => name === channel);
  return own === undefined
    ? hidden.length > 0
      ? "hidden"
      : "missing"
    : onEveryPath(optionIn(app, own, "access")).state;
}

/** What is left to do for a channel of `contract`, `undefined` when it says who may send. */
function detailOf(
  app: UpgradeApp,
  contract: string,
  channel: Member,
  services: readonly Service[],
): string | undefined {
  const accepted = services.map((service) => acceptedBy(app, service, channel.name));
  const isAccepted = services.length > 0 && accepted.every((it) => it === "there");
  if (isGuarded(app, channel) || isAccepted) {
    return undefined;
  }
  const name = `\`${channel.name}\` of ${contract}`;
  if (onEveryPath(optionIn(app, channel, "requires")).state === "hidden") {
    return `${name} is built somewhere else: look whether it has a \`requires\``;
  }
  if (services.length === 0) {
    return `${name} has no \`requires\`; no service of this contract was found, so look whether it has an \`access\` for it`;
  }
  return accepted.includes("missing")
    ? `${name} has no \`requires\`, and its service no \`access\` for it`
    : `${name} has no \`requires\`, and the code doesn't show whether its service has an \`access\` for it`;
}

export const channelRequires: UpgradeNote = {
  id: "channel-requires",
  title: "A channel says who may send to it",
  todo: 'Declare in the contract what a sender must hold (`requires`). If any user may send, say so on the service: `channels: { name: { access: "authenticated", handler } }`. Without either, the server warns, and a test app with `strictWarnings` doesn\'t start.',
  detect: (app) => {
    const services = servicesOf(app);
    return contractsOf(app).flatMap((contract) => {
      const name = `\`${contractName(app, contract)}\``;
      const own = services.filter((service) => service.contract === contract);
      const { members, hidden } = definedIn(app, contract, "channels");
      return [
        ...members.flatMap((channel) => {
          const detail = detailOf(app, name, channel, own);
          return detail === undefined ? [] : [app.at(channel.node, detail)];
        }),
        ...hidden.map((node) =>
          app.at(
            node,
            `the code doesn't show which channels of ${name} are here: look for one without \`requires\``,
          ),
        ),
      ];
    });
  },
};
