const test = require('node:test');
const assert = require('node:assert/strict');
const {
  formatDeviceId,
  parseRoleList,
  resolveCurrentCharacter,
  resolveSelectedCharacter,
} = require('../src/services/roleApi');

test('formats the V3 device identity as a server MAC', () => {
  assert.equal(formatDeviceId('AABBCCDDEEFF'), 'AA:BB:CC:DD:EE:FF');
});

test('keeps the complete device role list and its selected role', () => {
  const roles = parseRoleList(
    {
      code: 200,
      data: [
        {
          character_id: 'selected',
          character_title: 'Selected role',
          character_name: 'Assistant',
          is_selected: true,
        },
        {
          character_id: 'another',
          character_name: 'Another role',
        },
      ],
    },
  );
  assert.deepEqual(
    roles.map(role => role.id),
    ['selected', 'another'],
  );
  assert.equal(roles[0].name, 'Selected role');
  assert.equal(roles[0].title, 'Assistant');
  assert.equal(resolveSelectedCharacter(roles), 'selected');
});

test('resolves the current character from server device details', () => {
  const roles = [
    {id: 'zh_ai', name: '小智', title: 'AI助手'},
  ];
  assert.equal(
    resolveCurrentCharacter(
      {code: 200, data: {current_character_id: 'zh_ai'}},
      roles,
    ),
    'zh_ai',
  );
  assert.equal(
    resolveCurrentCharacter({code: 200, data: {character: '小智'}}, roles),
    'zh_ai',
  );
});
