require("dotenv").config();
require("@nomicfoundation/hardhat-toolbox");
require("./tasks/parimpar");

const { SEPOLIA_RPC_URL, PRIVATE_KEY, PRIVATE_KEY_2, ETHERSCAN_API_KEY } = process.env;
const accounts = [PRIVATE_KEY, PRIVATE_KEY_2].filter(Boolean);

const networks = {};
if (SEPOLIA_RPC_URL) {
  networks.sepolia = { url: SEPOLIA_RPC_URL, accounts, chainId: 11155111 };
}

module.exports = {
  solidity: {
    version: "0.8.24",
    settings: { optimizer: { enabled: true, runs: 200 } },
  },
  networks,
  etherscan: { apiKey: ETHERSCAN_API_KEY || "" },
};
