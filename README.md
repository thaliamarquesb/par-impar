# ParImpar — Contrato de apostas com commit-reveal (aula 12)

Grupo: Thalia Marques Batista e Marcos Vinícius Alves Medeiros

## Regras do jogo
1. **Criador** cria o jogo com `commitment = keccak256(abi.encode(contrato, chainId, criador, bit, salt))` + valor (stake). O bit fica oculto.
2. **Desafiante** entra com o **mesmo valor** e escolhe seu bit (0/1).
3. **Criador revela** `(bit, salt)` dentro do prazo. Soma **par** → criador vence; **ímpar** → desafiante vence. Vencedor recebe `2 × stake` (via `withdraw`).
4. Criador some? Após o prazo, o desafiante chama `claimTimeout` e leva tudo.
5. Ninguém entrou? O criador chama `cancelGame` e recupera o stake.

## Segurança (o que foi tratado e como)
| Risco | Mitigação |
|---|---|
| Ver o bit do criador | Só o hash vai on-chain; salt de 32 bytes aleatórios (1 bit sem salt seria quebrado por força bruta) |
| Criador trocar o bit | `reveal` exige hash idêntico ao commitment |
| Copiar commitment de outro jogo | Hash inclui endereço do criador, do contrato e `chainid` |
| **Reuso de nonce/salt** (tema da aula) | `commitmentUsed[criador][hash]` rejeita commitment repetido |
| Criador desistir ao ver o bit do desafiante | Não existe cancelamento após alguém entrar; não revelar = perder o pote (mesmo prejuízo de perder) |
| Criador travar o dinheiro do desafiante | `claimTimeout` após `revealDeadline` |
| Reentrância | Pull-payment (`withdraw`) + checks-effects-interactions + `nonReentrant` (testado com contrato atacante) |
| Aleatoriedade fraca | Não usa `blockhash`/`timestamp` como fonte de aleatoriedade; o acaso vem dos bits dos jogadores |
| Overflow | Solidity 0.8 (checado) |
| Admin malicioso / taxas | Não há dono, taxa nem upgrade |
| ETH preso | Sem `receive`/`fallback`; só `payable` em `createGame`/`joinGame` |
| Front-running do `join` | Só o primeiro entra; os demais revertem sem perder fundos |
| Entradas inválidas | stake > 0, bit ∈ {0,1}, janela entre 10 min e 7 dias, estados validados |

Observações: `block.timestamp` é usado só para prazos (manipulação de segundos é irrelevante com janelas ≥ 10 min). **Nunca calcule o commitment enviando o salt a um nó RPC**; use `utils/commitment.js` off-chain.

## Como rodar localmente
```bash
npm install
npx hardhat compile
npx hardhat test
npx hardhat coverage      # opcional
```

## Extra (5 pts): deploy na Sepolia + uso
```bash
cp .env.example .env      # preencha RPC, 2 chaves de contas de TESTE (0x...), Etherscan
npx hardhat run scripts/deploy.js --network sepolia
# supondo CONTRACT=0x... (endereço impresso no deploy)
npx hardhat pi-create   --network sepolia --contract $CONTRACT --bit 1 --stake 0.001
npx hardhat pi-join     --network sepolia --contract $CONTRACT --id 1 --bit 0      # signer 1
npx hardhat pi-reveal   --network sepolia --contract $CONTRACT --id 1               # signer 0
npx hardhat pi-show     --network sepolia --contract $CONTRACT --id 1
npx hardhat pi-withdraw --network sepolia --contract $CONTRACT --signer 0   # ou 1, quem venceu
```
No Windows PowerShell, troque `$CONTRACT` por `$env:CONTRACT` ou cole o endereço direto.
Para a entrega, guarde: endereço do contrato, link do Etherscan e os hashes das transações (create, join, reveal, withdraw).

## Estrutura
- `contracts/ParImpar.sol` — contrato
- `contracts/test/ReentrancyAttacker.sol` — contrato atacante (só teste)
- `test/ParImpar.test.js` — testes (fluxo, 4 combinações de bits, timeout, cancelamento, ataques)
- `utils/commitment.js` — commitment/salt off-chain
- `scripts/deploy.js`, `tasks/parimpar.js` — deploy e interação
