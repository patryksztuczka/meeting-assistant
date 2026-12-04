import { Option } from "effect";

const normalized = (address: string) => address.trim().toLowerCase();

export const isBootstrapAdmin = (
  bootstrapAdminEmail: Option.Option<string>,
  addresses: ReadonlyArray<string>,
): boolean =>
  Option.exists(
    Option.filter(Option.map(bootstrapAdminEmail, normalized), (email) => email !== ""),
    (email) => addresses.some((address) => normalized(address) === email),
  );
