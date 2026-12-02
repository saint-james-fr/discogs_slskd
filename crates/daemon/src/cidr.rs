//! A network prefix, for deciding whose `X-Forwarded-Proto` may be believed.
//!
//! Hand-rolled: one comparison, and a dependency for it would be a dependency to audit forever.

use std::net::IpAddr;
use std::str::FromStr;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Cidr {
    network: IpAddr,
    prefix: u8,
}

impl Cidr {
    pub(crate) fn contains(&self, address: IpAddr) -> bool {
        match (self.network, address) {
            (IpAddr::V4(network), IpAddr::V4(address)) => {
                let mask = mask_v4(self.prefix);
                u32::from(network) & mask == u32::from(address) & mask
            }
            (IpAddr::V6(network), IpAddr::V6(address)) => {
                let mask = mask_v6(self.prefix);
                u128::from(network) & mask == u128::from(address) & mask
            }
            _ => false,
        }
    }
}

impl FromStr for Cidr {
    type Err = String;

    fn from_str(text: &str) -> Result<Self, Self::Err> {
        let (address, prefix) = text
            .split_once('/')
            .ok_or_else(|| format!("`{text}` is not a network: expected address/prefix"))?;
        let address: IpAddr = address
            .parse()
            .map_err(|_error| format!("`{address}` is not an IP address"))?;
        let prefix: u8 = prefix
            .parse()
            .map_err(|_error| format!("`{prefix}` is not a prefix length"))?;
        let bits = if address.is_ipv4() { 32 } else { 128 };
        if prefix > bits {
            return Err(format!("a prefix for that address is at most {bits}"));
        }
        Ok(Self {
            network: address,
            prefix,
        })
    }
}

fn mask_v4(prefix: u8) -> u32 {
    if prefix == 0 {
        return 0;
    }
    u32::MAX << (32 - u32::from(prefix))
}

fn mask_v6(prefix: u8) -> u128 {
    if prefix == 0 {
        return 0;
    }
    u128::MAX << (128 - u32::from(prefix))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cidr(text: &str) -> Cidr {
        text.parse().unwrap()
    }

    #[test]
    fn a_v4_network_holds_its_own_addresses() {
        let lan = cidr("192.168.1.0/24");
        assert!(lan.contains("192.168.1.10".parse().unwrap()));
        assert!(!lan.contains("192.168.2.22".parse().unwrap()));
        assert!(!lan.contains("::1".parse().unwrap()));
    }

    #[test]
    fn the_host_prefix_names_one_address() {
        let loopback = cidr("127.0.0.1/32");
        assert!(loopback.contains("127.0.0.1".parse().unwrap()));
        assert!(!loopback.contains("127.0.0.2".parse().unwrap()));
    }

    #[test]
    fn a_v6_network_works_the_same_way() {
        let docker = cidr("fd00::/8");
        assert!(docker.contains("fd00::1".parse().unwrap()));
        assert!(!docker.contains("fe80::1".parse().unwrap()));
    }

    #[test]
    fn zero_matches_everything_of_its_family() {
        assert!(cidr("0.0.0.0/0").contains("8.8.8.8".parse().unwrap()));
    }

    #[test]
    fn nonsense_is_refused() {
        assert!("10.0.0.0".parse::<Cidr>().is_err());
        assert!("10.0.0.0/33".parse::<Cidr>().is_err());
        assert!("not-an-address/8".parse::<Cidr>().is_err());
    }
}
