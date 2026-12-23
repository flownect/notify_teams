// Messages affichés dans Teams.

function phrase(n) {
  const titre = n.carte.titre;
  if (n.type === 'carte_deplacee') {
    return n.ancienStatut
      ? `${titre} est passée de « ${n.ancienStatut} » à « ${n.nouveauStatut} »`
      : `${titre} est passée à « ${n.nouveauStatut} »`;
  }
  if (n.type === 'commentaire') return `Nouveau commentaire sur ${titre}`;
  return titre;
}

const texte = (text, plus = {}) => ({ type: 'TextBlock', text, wrap: true, ...plus });

function base(resume, body, actions) {
  return {
    type: 'message',
    summary: resume, // texte de la bannière de notification
    attachments: [{
      contentType: 'application/vnd.microsoft.card.adaptive',
      content: {
        type: 'AdaptiveCard',
        $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
        version: '1.4',
        body,
        actions
      }
    }]
  };
}

const ouvrir = (url) => ({ type: 'Action.OpenUrl', title: 'Ouvrir la carte', url });

function carteNotification(n) {
  const resume = phrase(n);
  const body = [texte(resume, { weight: 'Bolder', size: 'Medium' })];
  if (n.auteur) body.push(texte(`Par ${n.auteur}`, { isSubtle: true, spacing: 'None' }));
  if (n.message) body.push(texte(n.message));
  body.push({
    type: 'Input.Text',
    id: 'commentaire',
    label: 'Votre commentaire',
    isMultiline: true,
    maxLength: 2000,
    isRequired: true,
    errorMessage: 'Écrivez un commentaire avant d\'envoyer.'
  });
  return base(resume, body, [
    {
      type: 'Action.Submit',
      title: 'Envoyer',
      data: { action: 'commenter', carteId: n.carte.id, carteUrl: n.carte.url, resume }
    },
    { ...ouvrir(n.carte.url), associatedInputs: 'none' }
  ]);
}

function carteConfirmee({ resume, carteUrl, commentaire, modeTest }) {
  const statut = modeTest
    ? '✓ Commentaire reçu par le bot (mode test, pas encore relié à l\'outil)'
    : '✓ Commentaire ajouté à la carte';
  return base(resume, [
    texte(resume, { weight: 'Bolder', size: 'Medium' }),
    texte(statut),
    texte(`« ${commentaire} »`, { isSubtle: true })
  ], [ouvrir(carteUrl)]);
}

module.exports = { carteNotification, carteConfirmee };
