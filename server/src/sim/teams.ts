export interface TeamDefinition {
  code: string;
  name: string;
  players: string[];
  bowlerIndices: number[];
}

export const DEMO_TEAM_A: TeamDefinition = {
  code: 'GAN',
  name: 'Ganga Strikers',
  players: [
    'R. Meher',
    'A. Kulkarni',
    'S. Varma',
    'V. Nair',
    'T. Rawat',
    'P. Deshmukh',
    'M. Joshi',
    'D. Thakur',
    'N. Gill',
    'Y. Chauhan',
    'H. Tiwari'
  ],
  bowlerIndices: [5, 6, 7, 8, 9, 10]
};

export const DEMO_TEAM_B: TeamDefinition = {
  code: 'VIN',
  name: 'Vindhya Tigers',
  players: [
    'K. Sharma',
    'P. Iyer',
    'B. Reddy',
    'R. Verma',
    'S. Ghosh',
    'A. Mishra',
    'K. Dutta',
    'N. Yadav',
    'J. Patel',
    'M. Khan',
    'U. Singh'
  ],
  bowlerIndices: [5, 6, 7, 8, 9, 10]
};

export const PRACTICE_TEAM_A: TeamDefinition = {
  code: 'DEC',
  name: 'Deccan Falcons',
  players: [
    'A. Rao',
    'K. Menon',
    'S. Shetty',
    'P. Hegde',
    'V. Pai',
    'R. Kamath',
    'N. Bhat',
    'D. Gowda',
    'T. Murthy',
    'H. Nayak',
    'M. Prabhu'
  ],
  bowlerIndices: [5, 6, 7, 8, 9, 10]
};

export const PRACTICE_TEAM_B: TeamDefinition = {
  code: 'KON',
  name: 'Konkan Mariners',
  players: [
    'S. Sawant',
    'R. Naik',
    'A. Kadam',
    'V. Pawar',
    'P. Rane',
    'K. Shinde',
    'M. More',
    'N. Jadhav',
    'D. Salvi',
    'T. Parab',
    'U. Bhosale'
  ],
  bowlerIndices: [5, 6, 7, 8, 9, 10]
};
