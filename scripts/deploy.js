const hre = require("hardhat");

async function main() {
  const [deployer] = await hre.ethers.getSigners();
  console.log("Rede:", hre.network.name);
  console.log("Deployer:", deployer.address);

  const game = await hre.ethers.deployContract("ParImpar");
  await game.waitForDeployment();
  const address = await game.getAddress();
  console.log("ParImpar implantado em:", address);

  if (hre.network.name === "sepolia") {
    console.log("Aguardando confirmações para verificar no Etherscan...");
    await game.deploymentTransaction().wait(5);
    try {
      await hre.run("verify:verify", { address, constructorArguments: [] });
      console.log("Verificado no Etherscan.");
    } catch (e) {
      console.log("Verificação falhou (pode já estar verificado):", e.message);
    }
    console.log(`https://sepolia.etherscan.io/address/${address}`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
