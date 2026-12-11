// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title ParImpar
 * @notice Aposta Par-Ímpar entre dois participantes usando esquema de compromisso (commit-reveal).
 *
 * Fluxo:
 *  1. CRIADOR cria o jogo enviando `commitment = keccak256(chainid, contrato, criador, bit, salt)`
 *     e o valor da aposta (stake). O bit fica oculto.
 *  2. DESAFIANTE entra com o mesmo valor e escolhe o SEU bit (público).
 *  3. CRIADOR revela (bit, salt) dentro do prazo. Se (bitCriador + bitDesafiante) é PAR,
 *     o criador vence; se é ÍMPAR, o desafiante vence. O vencedor recebe 2x stake.
 *  4. Se o criador não revelar no prazo, o desafiante leva tudo (claimTimeout).
 *  5. Se ninguém entrou, o criador pode cancelar e recuperar o stake.
 *
 * Justiça: o criador se compromete ANTES de ver o bit do desafiante e não pode mudá-lo;
 * o desafiante só vê um hash. Não-revelar equivale a perder (mesmo prejuízo), então não há vantagem.
 *
 * Segurança: pull-payment (saques via withdraw), checks-effects-interactions, guarda de reentrância,
 * sem aleatoriedade on-chain, sem dono/admin, sem taxa, Solidity 0.8 (overflow checado).
 */
contract ParImpar {
    enum Status { None, Open, Joined, Finished, Cancelled }

    struct Game {
        address creator;
        address challenger;
        uint256 stake;
        bytes32 commitment;
        uint64 revealWindow;
        uint64 revealDeadline;
        uint8 challengerBit;
        Status status;
    }

    uint64 public constant MIN_REVEAL_WINDOW = 10 minutes;
    uint64 public constant MAX_REVEAL_WINDOW = 7 days;

    uint256 public gameCount;
    mapping(uint256 => Game) public games;
    mapping(address => uint256) public pendingWithdrawals;
    /// @dev impede reutilizar o mesmo commitment (ou seja, o mesmo salt/bit) pelo mesmo criador
    mapping(address => mapping(bytes32 => bool)) public commitmentUsed;

    uint256 private _locked = 1;

    error ZeroStake();
    error EmptyCommitment();
    error InvalidRevealWindow();
    error CommitmentAlreadyUsed();
    error InvalidStatus();
    error CreatorCannotJoin();
    error WrongStake();
    error InvalidBit();
    error NotCreator();
    error DeadlinePassed();
    error DeadlineNotPassed();
    error InvalidReveal();
    error NothingToWithdraw();
    error TransferFailed();
    error ReentrantCall();

    event GameCreated(uint256 indexed id, address indexed creator, uint256 stake, bytes32 commitment, uint64 revealWindow);
    event GameJoined(uint256 indexed id, address indexed challenger, uint8 challengerBit, uint64 revealDeadline);
    event GameRevealed(uint256 indexed id, uint8 creatorBit, uint8 challengerBit, address indexed winner, uint256 prize);
    event GameTimedOut(uint256 indexed id, address indexed challenger, uint256 prize);
    event GameCancelled(uint256 indexed id);
    event Withdrawal(address indexed account, uint256 amount);

    modifier nonReentrant() {
        if (_locked != 1) revert ReentrantCall();
        _locked = 2;
        _;
        _locked = 1;
    }

    /// @notice Cria um jogo. `commitment` deve ser calculado off-chain com um salt aleatório de 32 bytes.
    function createGame(bytes32 commitment, uint64 revealWindow) external payable returns (uint256 id) {
        if (msg.value == 0) revert ZeroStake();
        if (commitment == bytes32(0)) revert EmptyCommitment();
        if (revealWindow < MIN_REVEAL_WINDOW || revealWindow > MAX_REVEAL_WINDOW) revert InvalidRevealWindow();
        if (commitmentUsed[msg.sender][commitment]) revert CommitmentAlreadyUsed();

        commitmentUsed[msg.sender][commitment] = true;
        id = ++gameCount;
        games[id] = Game({
            creator: msg.sender,
            challenger: address(0),
            stake: msg.value,
            commitment: commitment,
            revealWindow: revealWindow,
            revealDeadline: 0,
            challengerBit: 0,
            status: Status.Open
        });

        emit GameCreated(id, msg.sender, msg.value, commitment, revealWindow);
    }

    /// @notice Entra em um jogo aberto com o mesmo valor do criador e escolhe o bit (0 ou 1).
    function joinGame(uint256 id, uint8 bit) external payable {
        Game storage g = games[id];
        if (g.status != Status.Open) revert InvalidStatus();
        if (msg.sender == g.creator) revert CreatorCannotJoin();
        if (msg.value != g.stake) revert WrongStake();
        if (bit > 1) revert InvalidBit();

        g.challenger = msg.sender;
        g.challengerBit = bit;
        g.status = Status.Joined;
        g.revealDeadline = uint64(block.timestamp) + g.revealWindow;

        emit GameJoined(id, msg.sender, bit, g.revealDeadline);
    }

    /// @notice O criador revela (bit, salt). Decide o vencedor e credita o prêmio (saque via withdraw).
    function reveal(uint256 id, uint8 bit, bytes32 salt) external {
        Game storage g = games[id];
        if (g.status != Status.Joined) revert InvalidStatus();
        if (msg.sender != g.creator) revert NotCreator();
        if (block.timestamp > g.revealDeadline) revert DeadlinePassed();
        if (bit > 1) revert InvalidBit();
        if (_commit(msg.sender, bit, salt) != g.commitment) revert InvalidReveal();

        g.status = Status.Finished; // effects antes de qualquer outra coisa

        address winner = ((bit + g.challengerBit) % 2 == 0) ? g.creator : g.challenger;
        uint256 prize = g.stake * 2;
        pendingWithdrawals[winner] += prize;

        emit GameRevealed(id, bit, g.challengerBit, winner, prize);
    }

    /// @notice Após o prazo sem revelação, o desafiante leva o prêmio. Qualquer um pode chamar.
    function claimTimeout(uint256 id) external {
        Game storage g = games[id];
        if (g.status != Status.Joined) revert InvalidStatus();
        if (block.timestamp <= g.revealDeadline) revert DeadlineNotPassed();

        g.status = Status.Finished;
        uint256 prize = g.stake * 2;
        pendingWithdrawals[g.challenger] += prize;

        emit GameTimedOut(id, g.challenger, prize);
    }

    /// @notice O criador cancela um jogo que ninguém aceitou e recupera o stake.
    function cancelGame(uint256 id) external {
        Game storage g = games[id];
        if (g.status != Status.Open) revert InvalidStatus();
        if (msg.sender != g.creator) revert NotCreator();

        g.status = Status.Cancelled;
        pendingWithdrawals[msg.sender] += g.stake;

        emit GameCancelled(id);
    }

    /// @notice Saca o saldo acumulado (padrão pull-payment).
    function withdraw() external nonReentrant {
        uint256 amount = pendingWithdrawals[msg.sender];
        if (amount == 0) revert NothingToWithdraw();

        pendingWithdrawals[msg.sender] = 0; // effects antes da interação
        (bool ok, ) = msg.sender.call{value: amount}("");
        if (!ok) revert TransferFailed();

        emit Withdrawal(msg.sender, amount);
    }

    function _commit(address creator, uint8 bit, bytes32 salt) private view returns (bytes32) {
        return keccak256(abi.encode(address(this), block.chainid, creator, bit, salt));
    }
}
