// A channel whose contract has no `requires` and whose service says nothing about
// `access`: any user may send to it, and the server warns.

import type { CallExpression } from "ts-morph";
import type { UpgradeApp } from "../app";
import {
  contractName,
  contractsOf,
  definedIn,
  type Member,
  type Service,
  servicesOf,
} from "../code/services";
import { optionOf, textOf } from "../code/values";
import type { UpgradeNote } from "../notes";

/** Whether the contract says what a sender must hold, or that no server takes the message. */
function isGuarded(app: UpgradeApp, { value }: Member): boolean {
  const served = optionOf(app, value, "serve");
  const byHost = served.state === "there" && textOf(app, served.value) === "host";
  return byHost || optionOf(app, value, "requires").state === "there";
}

/** Whether `service` names an `access` for the channel, which says that this is on purpose. */
function isAccepted(app: UpgradeApp, service: Service, channel: string): boolean {
  const own = definedIn(app, service.call, "channels").members.find(({ name }) => name === channel);
  return own !== undefined && optionOf(app, own.value, "access").state === "there";
}

function detailOf(app: UpgradeApp, contract: CallExpression, channel: string, known: boolean) {
  const name = `\`${channel}\` of \`${contractName(app, contract)}\``;
  return known
    ? `${name} has no \`requires\`, and its service no \`access\` for it`
    : `${name} has no \`requires\`; no service of this contract was found, so look whether it has an \`access\` for it`;
}

export const channelRequires: UpgradeNote = {
  id: "channel-requires",
  title: "A channel says who may send to it",
  todo: 'Declare in the contract what a sender must hold (`requires`). If any user may send, say so on the service: `channels: { name: { access: "authenticated", handler } }`. Without either, the server warns, and a test app with `strictWarnings` doesn\'t start.',
  detect: (app) => {
    const services = servicesOf(app);
    return contractsOf(app).flatMap((contract) => {
      const own = services.filter((service) => service.contract === contract);
      return definedIn(app, contract, "channels")
        .members.filter((channel) => !isGuarded(app, channel))
        .filter(({ name }) => own.length === 0 || !own.every((it) => isAccepted(app, it, name)))
        .map(({ name, node }) => app.at(node, detailOf(app, contract, name, own.length > 0)));
    });
  },
};
